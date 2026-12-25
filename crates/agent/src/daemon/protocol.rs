//! Length-prefixed binary frame protocol for agent ↔ daemon communication.
//!
//! Frame format: `[type: 1 byte][length: 4 bytes BE][payload: length bytes]`
//!
//! This protocol is intentionally simple and binary to avoid JSON/base64
//! overhead on the local Unix socket path. JSON-RPC encoding only happens
//! at the agent-to-desktop boundary.

use std::io;
#[cfg(test)]
use std::io::{Read, Write};
use std::time::Duration;

use termihub_core::connection::SessionEndCause;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

// ── Message type constants ──────────────────────────────────────────

/// Agent → Daemon: raw input bytes for the PTY.
pub const MSG_INPUT: u8 = 0x01;
/// Agent → Daemon: resize PTY (payload: cols u16 BE + rows u16 BE).
pub const MSG_RESIZE: u8 = 0x02;
/// Agent → Daemon: detach (empty payload). The daemon acknowledges it by dropping
/// this connection (EOF), after which the session runs unattached — so a worker
/// that has read that EOF knows it no longer holds the session (#3410).
pub const MSG_DETACH: u8 = 0x03;
/// Agent → Daemon: kill shell and exit (empty payload).
pub const MSG_KILL: u8 = 0x04;
/// Agent → Daemon: request the current ring buffer contents without reconnecting.
pub const MSG_QUERY_BUFFER: u8 = 0x05;
/// Agent → Daemon: declare how a newly-connecting worker wants to attach
/// (payload: one byte — [`INTENT_TAKEOVER`] or [`INTENT_RECOVERY`]). Sent as the
/// first frame right after connecting.
///
/// `state.json` is shared per-user across every `--stdio` worker (one per
/// attached desktop, ADR-11). Without this hint the daemon evicts its current
/// writer on every `accept`, so a second desktop's worker recovering sessions on
/// startup silently steals the first desktop's live terminals. A
/// worker that is *recovering* declares [`INTENT_RECOVERY`] and the daemon
/// refuses to evict a still-attached live writer; a deliberate re-attach or the
/// fresh spawn declares [`INTENT_TAKEOVER`] and keeps the historical behavior.
/// A worker that sends no intent while a writer is attached is refused, never
/// taken for a takeover (#3932): only a declared takeover evicts.
///
/// A pre-AGT-015 daemon does not read this frame before its handshake and its
/// command loop ignores the unknown type, so a current worker connecting to an
/// old daemon still works (the guard simply does not apply there).
pub const MSG_ATTACH_INTENT: u8 = 0x06;

/// Agent → Daemon: a process list / kill request for this session's backend
/// (#3210). Payload: JSON [`ProcessRequest`](super::process_rpc::ProcessRequest).
/// Sent only to a daemon that advertised [`CAP_PROCESSES`] in
/// [`MSG_CAPABILITIES`]; a pre-#3210 daemon would ignore it.
pub const MSG_PROCESS_REQUEST: u8 = 0x07;

/// Agent → Daemon: a monitoring subscribe / unsubscribe / interval / pause
/// request for this session's backend (#3871). Payload: JSON
/// [`MonitoringRequest`](super::monitoring_rpc::MonitoringRequest). Sent only to
/// a daemon that advertised [`CAP_MONITORING`] in [`MSG_CAPABILITIES`].
pub const MSG_MONITORING_REQUEST: u8 = 0x08;

/// Agent → Daemon: a file operation for this session's backend (#3242).
/// Payload: JSON [`FileRequest`](super::files_rpc::FileRequest). Sent only to
/// a daemon that advertised [`CAP_FILES`] in [`MSG_CAPABILITIES`].
pub const MSG_FILE_REQUEST: u8 = 0x09;

/// Agent → Daemon: one slice of a write's contents (#3242), following its
/// [`MSG_FILE_REQUEST`]. Payload: the request id (u64 BE) then at most
/// [`CHUNK_SIZE`](super::files_rpc::CHUNK_SIZE) bytes.
pub const MSG_FILE_WRITE_DATA: u8 = 0x0A;

/// Agent → Daemon: the optional features this worker understands (#3140), sent
/// right after [`MSG_ATTACH_INTENT`]. Payload: one flag byte ([`CAP_HEARTBEAT`],
/// [`CAP_OUTPUT_CREDIT`]).
/// The mirror of [`MSG_CAPABILITIES`]: a pre-#3140 daemon ignores the unknown
/// frame, and a pre-#3140 worker never sends it, so the daemon reads "no
/// optional features" and never heartbeat-reaps that worker.
pub const MSG_AGENT_CAPABILITIES: u8 = 0x0B;

/// Agent → Daemon: heartbeat probe (#3140). Empty payload. The daemon answers
/// with [`MSG_PONG`] and nothing else — no output, no buffer replay. Sent only
/// to a daemon that advertised [`CAP_HEARTBEAT`], and only after a stretch of
/// receive silence (see [`crate::daemon::heartbeat`]).
pub const MSG_PING: u8 = 0x0C;

/// Agent → Daemon: the answer to a [`MSG_DAEMON_PING`] (#3140). Empty payload.
pub const MSG_AGENT_PONG: u8 = 0x0D;

/// Agent → Daemon: pause (`1`) or resume (`0`) reading the session's output
/// (#4416). Payload: one byte. While paused the daemon stops reading its
/// backend's output channel, so the program is backpressured through its PTY;
/// input and every other frame keep flowing. The pause belongs to the worker
/// that sent it: a newly attached worker starts flowing, and an unattached
/// daemon always reads (into its ring buffer). Sent only to a daemon that
/// advertised [`CAP_OUTPUT_FLOW`]; a daemon from before it logs and skips the
/// unknown frame.
pub const MSG_OUTPUT_FLOW: u8 = 0x0E;

/// Agent → Daemon: output credit returned (#4439). Payload: `u32` BE, the
/// number of [`MSG_OUTPUT`] / [`MSG_BUFFER_REPLAY`] payload bytes the worker has
/// written to its transport (or discarded) since its last ack. Sent only when
/// both sides advertised [`CAP_OUTPUT_CREDIT`]; the daemon then keeps at most
/// [`OUTPUT_CREDIT_WINDOW`] output bytes sent but unacknowledged, and stops
/// reading its backend's output while the window is used up. The window holds
/// from attach: until the worker's capabilities arrive, the daemon assumes it
/// takes credit (#4768).
pub const MSG_OUTPUT_ACK: u8 = 0x0F;

/// Agent → Daemon: a serial line state / action request for this session's
/// port (#6761). Payload: JSON
/// [`SerialLineRequest`](super::serial_line_rpc::SerialLineRequest). Sent only
/// to a daemon that advertised [`CAP2_SERIAL_LINE`] in [`MSG_CAPABILITIES`];
/// a daemon from before it would log and skip the unknown frame.
pub const MSG_SERIAL_LINE_REQUEST: u8 = 0x10;

/// Output bytes a daemon keeps sent but unacknowledged to a worker that
/// returns credit with [`MSG_OUTPUT_ACK`] (#4439). Matches the worker's
/// per-session transport budget, so the bytes queued on the worker's transport
/// for one session stay bounded by it (plus one backend chunk) however late
/// any pause lands.
pub const OUTPUT_CREDIT_WINDOW: usize = 512 * 1024;

/// [`MSG_ATTACH_INTENT`] payload: evict any writer currently attached — the
/// historical accept behavior. Used by the spawn-path connect and explicit
/// re-attach.
pub const INTENT_TAKEOVER: u8 = 0x01;
/// [`MSG_ATTACH_INTENT`] payload: this is a session-recovery connect — the daemon
/// must REFUSE it (rather than evict) if a live writer is still attached, so a
/// second worker never steals a peer's live session.
pub const INTENT_RECOVERY: u8 = 0x00;

/// [`MSG_ERROR`] payload the daemon sends when it refuses an [`INTENT_RECOVERY`]
/// connect because a live writer is already attached. The recovering
/// worker matches this exact marker and leaves the session in the shared state
/// for its live owner instead of tearing it down.
pub const ERR_OWNED_BY_LIVE_PEER: &[u8] = b"AGT-015: session owned by a live connection";

/// Daemon → Agent: output bytes from the PTY.
pub const MSG_OUTPUT: u8 = 0x81;
/// Daemon → Agent: full ring buffer replay on connect.
pub const MSG_BUFFER_REPLAY: u8 = 0x82;
/// Daemon → Agent: shell exited (payload: exit_code i32 BE, then optionally one
/// end-cause byte, #5732, and one exit-status byte, #5742 — see [`encode_exit`]).
pub const MSG_EXITED: u8 = 0x83;
/// Daemon → Agent: error message (payload: UTF-8 string).
pub const MSG_ERROR: u8 = 0x84;
/// Daemon → Agent: daemon is ready to receive input.
pub const MSG_READY: u8 = 0x85;
/// Daemon → Agent: this connection has been **evicted** — another worker (another
/// desktop) attached with [`INTENT_TAKEOVER`] and now owns the session
/// (single-attach). Empty payload. Sent to the incumbent writer immediately before
/// the daemon drops its connection, so the evicted worker can report an explicit
/// "taken over" state to its desktop instead of an ambiguous EOF.
///
/// Append-only and backward compatible: a pre-SM-003 worker logs the unknown frame
/// type and then observes the EOF exactly as before; a pre-SM-003 daemon never
/// sends it, so a current worker falls back to the historical EOF handling.
pub const MSG_EVICTED: u8 = 0x86;
/// Daemon → Agent: the reply to a [`MSG_PROCESS_REQUEST`] (#3210). Payload:
/// JSON [`ProcessResponse`](super::process_rpc::ProcessResponse), carrying the
/// request's id. Only the connection that sent the request receives it.
pub const MSG_PROCESS_RESPONSE: u8 = 0x87;
/// Daemon → Agent: the optional features this daemon serves (#3210), sent in
/// the connect handshake just before [`MSG_READY`]. Payload: one flag byte
/// ([`CAP_PROCESSES`]). Append-only and backward compatible: a pre-#3210 worker
/// skips the unknown handshake frame; a pre-#3210 daemon never sends it, so a
/// current worker reads "no optional features".
pub const MSG_CAPABILITIES: u8 = 0x88;
/// Daemon → Agent: a monitoring event (#3871) — the reply to a
/// [`MSG_MONITORING_REQUEST`], or a stats sample / status transition streamed
/// from the backend's monitoring provider. Payload: JSON
/// [`MonitoringEvent`](super::monitoring_rpc::MonitoringEvent). Only the
/// connection that subscribed receives the stream.
pub const MSG_MONITORING_EVENT: u8 = 0x89;
/// Daemon → Agent: the reply to a [`MSG_FILE_REQUEST`] (#3242). Payload: JSON
/// [`FileResponse`](super::files_rpc::FileResponse), carrying the request's
/// id. Only the connection that sent the request receives it.
pub const MSG_FILE_RESPONSE: u8 = 0x8A;
/// Daemon → Agent: one slice of a read's contents (#3242), sent before the
/// read's [`MSG_FILE_RESPONSE`]. Payload: the request id (u64 BE) then at most
/// [`CHUNK_SIZE`](super::files_rpc::CHUNK_SIZE) bytes.
pub const MSG_FILE_READ_DATA: u8 = 0x8B;

/// Daemon → Agent: the answer to a [`MSG_PING`] (#3140). Empty payload. It is
/// never forwarded as terminal output; its arrival only proves the daemon is
/// alive.
pub const MSG_PONG: u8 = 0x8C;
/// Daemon → Agent: heartbeat probe (#3140). Empty payload. The worker answers
/// with [`MSG_AGENT_PONG`]. Sent only to a worker that advertised
/// [`CAP_HEARTBEAT`] in [`MSG_AGENT_CAPABILITIES`].
pub const MSG_DAEMON_PING: u8 = 0x8D;
/// Daemon → Agent: the session became **files-only** (#4081) — its SSH host
/// refused the shell but SFTP works, so the session stays up for files. Empty
/// payload. Sent to the attached worker when the backend reports it, and again
/// right after [`MSG_READY`] to every worker that attaches later, so a
/// re-attached or recovering worker learns it too. Append-only and backward
/// compatible: a pre-#4081 worker logs the unknown frame and carries on; a
/// pre-#4081 daemon never sends it, and its session ends as it always did.
pub const MSG_FILES_ONLY: u8 = 0x8E;
/// Daemon → Agent: one step of the session's in-place reconnect (#5396) — an
/// agent-hosted serial port reopening after its USB adapter dropped. Payload:
/// JSON `{"seq": u64, ...SessionReconnectStatus}` (see
/// `termihub_core::protocol::methods::ConnectionReconnectNotification`, without
/// its session id). Sent to the attached worker on every step, and the latest
/// running step again right after [`MSG_READY`] to a worker that attaches
/// mid-loop. Append-only: a pre-#5396 worker logs the unknown frame and carries
/// on; a pre-#5396 daemon never reopens, and its session ends on a drop.
pub const MSG_RECONNECT: u8 = 0x8F;
/// Daemon → Agent: the algorithms the session's SSH transport negotiated
/// (#5896). Payload: JSON
/// [`SshNegotiatedAlgorithms`](termihub_core::connection::SshNegotiatedAlgorithms).
/// Sent right after [`MSG_READY`] to every worker that attaches, for an SSH
/// session only. Append-only: a pre-#5896 worker logs the unknown frame and
/// carries on; a pre-#5896 daemon never sends it, and the desktop's security
/// popover then says only "Encrypted (SSH)".
pub const MSG_SSH_ALGORITHMS: u8 = 0x90;
/// Daemon → Agent: the reply to a [`MSG_SERIAL_LINE_REQUEST`] (#6761).
/// Payload: JSON
/// [`SerialLineResponse`](super::serial_line_rpc::SerialLineResponse),
/// carrying the request's id. Only the connection that sent the request
/// receives it.
pub const MSG_SERIAL_LINE_RESPONSE: u8 = 0x91;
/// Daemon → Agent: the session's prompt-driven auto-login **gave up**
/// (#8761) — a telnet device rejected the credentials, or a prompt did not
/// appear in time. Payload: JSON
/// [`AutoLoginFailure`](termihub_core::connection::AutoLoginFailure), never
/// the password. Sent to the attached worker when the backend reports it, and
/// again right after [`MSG_READY`] to every worker that attaches later.
/// Append-only: a pre-#8761 worker logs the unknown frame and carries on; a
/// pre-#8761 daemon never sends it, and the desktop shows no strip.
pub const MSG_AUTO_LOGIN_FAILURE: u8 = 0x92;

/// [`MSG_CAPABILITIES`] flag: the daemon serves [`MSG_PROCESS_REQUEST`] through
/// its session backend's process manager.
pub const CAP_PROCESSES: u8 = 0x01;

/// [`MSG_CAPABILITIES`] flag: the daemon serves [`MSG_MONITORING_REQUEST`]
/// through its session backend's monitoring provider (#3871).
pub const CAP_MONITORING: u8 = 0x02;

/// [`MSG_CAPABILITIES`] flag: the daemon serves [`MSG_FILE_REQUEST`] through
/// its session backend's file browser (#3242).
pub const CAP_FILES: u8 = 0x04;

/// [`MSG_CAPABILITIES`] / [`MSG_AGENT_CAPABILITIES`] flag: this side answers
/// heartbeat probes ([`MSG_PING`] / [`MSG_DAEMON_PING`]) (#3140). A peer is
/// only ever heartbeat-reaped when **both** sides advertised it, so a
/// pre-heartbeat daemon or worker (the normal case across an agent binary swap)
/// is never mistaken for a wedged one.
pub const CAP_HEARTBEAT: u8 = 0x08;

/// [`MSG_CAPABILITIES`] flag: the daemon also serves the ranged file requests
/// (`read_range` / `write_range` in [`MSG_FILE_REQUEST`]) through its session
/// backend's ranged file access (#3587). A daemon from before it does not set
/// it, so the worker never sends it a request it would drop.
pub const CAP_FILE_RANGES: u8 = 0x10;

/// [`MSG_CAPABILITIES`] flag: the daemon honors [`MSG_OUTPUT_FLOW`] (#4416). A
/// daemon from before it (it survives agent upgrades) does not set it, so the
/// worker knows that pausing it would have no effect.
pub const CAP_OUTPUT_FLOW: u8 = 0x20;

/// [`MSG_CAPABILITIES`] / [`MSG_AGENT_CAPABILITIES`] flag: this side takes part
/// in output credit ([`MSG_OUTPUT_ACK`], #4439). Credit applies only when both
/// sides set it: a daemon from before it never limits output, and a worker
/// from before it is never limited (it would never return credit).
pub const CAP_OUTPUT_CREDIT: u8 = 0x40;

/// [`MSG_CAPABILITIES`] flag: the daemon also serves the `realpath` file
/// request in [`MSG_FILE_REQUEST`] (#5333), resolving a path through its
/// session backend. A daemon from before it (it survives agent upgrades) does
/// not set it, so the worker never sends it a request it would drop and
/// falls back to the lexical paste check instead.
pub const CAP_FILE_REALPATH: u8 = 0x80;

/// Second [`MSG_CAPABILITIES`] flag byte (#5736): the first byte ran out of
/// bits. A worker from before it reads only the first byte and ignores the
/// rest; a daemon from before it sends one byte, which a current worker
/// reads as "none of the second-byte features".
///
/// Flag: the daemon also serves the `truncate` file request in
/// [`MSG_FILE_REQUEST`], shortening a regular file through its session
/// backend. A daemon from before it would drop the unknown request, so the
/// worker answers "not supported" without asking and the upload restarts
/// from zero.
pub const CAP2_FILE_TRUNCATE: u8 = 0x01;

/// Second [`MSG_CAPABILITIES`] flag byte: the daemon's backend is a serial
/// port and it serves [`MSG_SERIAL_LINE_REQUEST`] (#6761). A daemon from
/// before it does not set it, so the worker never asks it and the desktop
/// hides the serial line rows for that session.
pub const CAP2_SERIAL_LINE: u8 = 0x02;

/// Second [`MSG_CAPABILITIES`] flag byte: the daemon also serves the
/// `replace_plan` and `replace` file requests in [`MSG_FILE_REQUEST`]
/// (#7370): whether a finished upload's partial can be moved over its
/// destination in one step, and that move. A daemon from before it would
/// drop the unknown requests, so the worker answers "not supported" without
/// asking and the upload writes its destination in place, as before.
pub const CAP2_FILE_REPLACE: u8 = 0x04;

/// Maximum allowed frame payload size (16 MiB).
const MAX_PAYLOAD_SIZE: u32 = 16 * 1024 * 1024;

/// Mid-frame read timeout for the session-daemon steady-state read loops (#3015).
///
/// Bounds only the time to receive the *rest* of a frame once its first byte has
/// arrived (see [`read_frame_async_capped_timeout`]); the wait for a frame's
/// first byte stays **unbounded**, so a legitimately idle-but-alive session — a
/// shell parked at a prompt for hours with no output — is never affected. The
/// value is deliberately generous so a genuinely busy peer streaming a 16 MiB
/// buffer replay is never tripped; only a peer that writes a partial frame and
/// then wedges reaches it, at which point the caller fails the session so the
/// normal reconnect/redrive path takes over.
///
/// This is the contained, protocol-change-free half of #3015: it
/// catches the *mid-frame stall* class of wedged-but-connected
/// peer. A peer that goes fully silent (sends no bytes at all) is caught by the
/// application-level heartbeat instead (#3140, [`crate::daemon::heartbeat`]).
pub const SESSION_MID_FRAME_TIMEOUT: Duration = Duration::from_secs(30);

/// Header size: 1 byte type + 4 bytes length.
const HEADER_SIZE: usize = 5;

// ── Frame struct ────────────────────────────────────────────────────

/// A parsed frame from the socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub msg_type: u8,
    pub payload: Vec<u8>,
}

// ── Blocking I/O (used by the daemon process) ───────────────────────

/// Read a single frame from a blocking reader.
///
/// Returns `Ok(None)` on clean EOF (0 bytes read for the header). EOF inside
/// the header is a truncated frame and an `UnexpectedEof` error.
#[cfg(test)]
pub fn read_frame(reader: &mut impl Read) -> io::Result<Option<Frame>> {
    let mut header = [0u8; HEADER_SIZE];
    match reader.read_exact(&mut header[..1]) {
        Ok(()) => {}
        Err(ref e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    reader
        .read_exact(&mut header[1..])
        .map_err(truncated_header_error)?;

    let msg_type = header[0];
    let length = u32::from_be_bytes([header[1], header[2], header[3], header[4]]);

    if length > MAX_PAYLOAD_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Frame payload too large: {length} bytes"),
        ));
    }

    let mut payload = vec![0u8; length as usize];
    if length > 0 {
        reader.read_exact(&mut payload)?;
    }

    Ok(Some(Frame { msg_type, payload }))
}

/// Write a single frame to a blocking writer.
#[cfg(test)]
pub fn write_frame(writer: &mut impl Write, msg_type: u8, payload: &[u8]) -> io::Result<()> {
    let length = payload.len() as u32;
    let mut header = [0u8; HEADER_SIZE];
    header[0] = msg_type;
    header[1..5].copy_from_slice(&length.to_be_bytes());

    writer.write_all(&header)?;
    if !payload.is_empty() {
        writer.write_all(payload)?;
    }
    writer.flush()?;
    Ok(())
}

// ── Async I/O (used by the daemon process and agent client) ─────────

/// Read a single frame from any async reader.
///
/// Generic over [`AsyncRead`] so the same code drives a Unix domain socket
/// on unix and a Windows named pipe on windows (see [`crate::daemon::transport`]).
///
/// Returns `Ok(None)` on clean EOF (before the first header byte); EOF inside a
/// header or payload is an error. Enforces the session-daemon payload ceiling
/// of [`MAX_PAYLOAD_SIZE`] (16 MiB) — session frames carry PTY buffer replays and
/// are legitimately large.
pub async fn read_frame_async<R>(reader: &mut R) -> io::Result<Option<Frame>>
where
    R: AsyncRead + Unpin + ?Sized,
{
    read_frame_async_capped(reader, MAX_PAYLOAD_SIZE).await
}

/// [`read_frame_async`] with a caller-supplied maximum payload size.
///
/// The cap is enforced **before** any payload buffer is allocated, so an
/// oversized length prefix costs nothing beyond reading the 5-byte header. This
/// lets a role with small frames (the host-wide registry, whose frames are a
/// handful of small JSON records) declare a far smaller ceiling than the session
/// daemon's 16 MiB, so a peer cannot make it pre-allocate a large buffer per
/// connection (see [`crate::registry_daemon`]).
pub async fn read_frame_async_capped<R>(
    reader: &mut R,
    max_payload: u32,
) -> io::Result<Option<Frame>>
where
    R: AsyncRead + Unpin + ?Sized,
{
    let mut header = [0u8; HEADER_SIZE];
    // Only EOF before the first header byte is a clean disconnect between
    // frames; EOF after it cut a frame off and is an error (#7730).
    match reader.read_exact(&mut header[..1]).await {
        Ok(_) => {}
        Err(ref e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    reader
        .read_exact(&mut header[1..])
        .await
        .map_err(truncated_header_error)?;
    read_frame_body(reader, header, max_payload).await.map(Some)
}

/// [`read_frame_async_capped`] with a **mid-frame** read timeout.
///
/// The wait for a frame's *first byte* is unbounded: a connected-but-idle peer
/// (a registry worker parked waiting for the next broadcast) legitimately blocks
/// there and must never be reaped. Once the first byte has arrived a frame has
/// begun, and the remaining header + payload bytes must all arrive within
/// `mid_frame_timeout`; a peer that writes a partial header and then stalls (a
/// local slowloris) trips the timeout and the caller drops the connection rather
/// than pinning the reader task forever. A clean EOF between frames still returns
/// `Ok(None)` — an idle disconnect is normal, not a timeout error.
pub async fn read_frame_async_capped_timeout<R>(
    reader: &mut R,
    max_payload: u32,
    mid_frame_timeout: Duration,
) -> io::Result<Option<Frame>>
where
    R: AsyncRead + Unpin + ?Sized,
{
    // First byte: unbounded — waiting here is a normal idle connection.
    let mut first = [0u8; 1];
    match reader.read_exact(&mut first).await {
        Ok(_) => {}
        Err(ref e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }

    // A frame has begun: bound the time to receive the rest of it.
    let rest = async {
        let mut header = [0u8; HEADER_SIZE];
        header[0] = first[0];
        reader
            .read_exact(&mut header[1..])
            .await
            .map_err(truncated_header_error)?;
        read_frame_body(reader, header, max_payload).await
    };
    match tokio::time::timeout(mid_frame_timeout, rest).await {
        Ok(Ok(frame)) => Ok(Some(frame)),
        Ok(Err(e)) => Err(e),
        Err(_elapsed) => Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Timed out mid-frame waiting for the rest of a frame",
        )),
    }
}

/// Read a session-daemon frame with the session payload ceiling and the
/// steady-state [`SESSION_MID_FRAME_TIMEOUT`] (#3015).
///
/// The session-daemon steady-state read loops (the [`crate::daemon::client`]
/// reader and the [`crate::daemon::process`] agent reader) use this instead of
/// the unbounded [`read_frame_async`]: a peer that begins a frame and then
/// wedges no longer parks the reader task forever, while an idle-but-alive peer
/// (no bytes in flight) is untouched because the first-byte wait is unbounded.
pub async fn read_session_frame_timeout<R>(reader: &mut R) -> io::Result<Option<Frame>>
where
    R: AsyncRead + Unpin + ?Sized,
{
    read_frame_async_capped_timeout(reader, MAX_PAYLOAD_SIZE, SESSION_MID_FRAME_TIMEOUT).await
}

/// Map an EOF while reading the rest of a frame header (after its first byte)
/// to a "Truncated frame header" error, so every reader reports a partial header
/// the same way. Other errors pass through unchanged.
fn truncated_header_error(e: io::Error) -> io::Error {
    if e.kind() == io::ErrorKind::UnexpectedEof {
        io::Error::new(io::ErrorKind::UnexpectedEof, "Truncated frame header")
    } else {
        e
    }
}

/// Validate a frame header against `max_payload` and read its payload.
///
/// Shared by every async read path so the size check always happens **before**
/// allocation. Assumes the full 5-byte `header` has already been read.
async fn read_frame_body<R>(
    reader: &mut R,
    header: [u8; HEADER_SIZE],
    max_payload: u32,
) -> io::Result<Frame>
where
    R: AsyncRead + Unpin + ?Sized,
{
    let msg_type = header[0];
    let length = u32::from_be_bytes([header[1], header[2], header[3], header[4]]);

    if length > max_payload {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Frame payload too large: {length} bytes"),
        ));
    }

    let mut payload = vec![0u8; length as usize];
    if length > 0 {
        reader.read_exact(&mut payload).await.map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                io::Error::new(io::ErrorKind::UnexpectedEof, "Truncated frame payload")
            } else {
                e
            }
        })?;
    }

    Ok(Frame { msg_type, payload })
}

/// Write a single frame to any async writer.
///
/// Generic over [`AsyncWrite`] so the same code drives a Unix domain socket
/// on unix and a Windows named pipe on windows (see [`crate::daemon::transport`]).
pub async fn write_frame_async<W>(writer: &mut W, msg_type: u8, payload: &[u8]) -> io::Result<()>
where
    W: AsyncWrite + Unpin + ?Sized,
{
    let length = payload.len() as u32;
    let mut header = [0u8; HEADER_SIZE];
    header[0] = msg_type;
    header[1..5].copy_from_slice(&length.to_be_bytes());

    writer.write_all(&header).await?;
    if !payload.is_empty() {
        writer.write_all(payload).await?;
    }
    writer.flush().await?;
    Ok(())
}

/// Encode one frame — header and payload — into a single buffer, the exact bytes
/// [`write_frame_async`] puts on the wire. Lets a frame be queued and written
/// later by another task (#3890).
pub fn encode_frame(msg_type: u8, payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(HEADER_SIZE + payload.len());
    frame.push(msg_type);
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(payload);
    frame
}

// ── Helper: encode resize payload ───────────────────────────────────

/// Encode cols and rows into a 4-byte resize payload.
pub fn encode_resize(cols: u16, rows: u16) -> [u8; 4] {
    let mut buf = [0u8; 4];
    buf[0..2].copy_from_slice(&cols.to_be_bytes());
    buf[2..4].copy_from_slice(&rows.to_be_bytes());
    buf
}

/// Decode cols and rows from a 4-byte resize payload.
pub fn decode_resize(payload: &[u8]) -> Option<(u16, u16)> {
    if payload.len() < 4 {
        return None;
    }
    let cols = u16::from_be_bytes([payload[0], payload[1]]);
    let rows = u16::from_be_bytes([payload[2], payload[3]]);
    Some((cols, rows))
}

/// Decode a [`MSG_OUTPUT_ACK`] payload: the credited byte count.
pub fn decode_output_ack(payload: &[u8]) -> Option<u32> {
    let bytes: [u8; 4] = payload.get(..4)?.try_into().ok()?;
    Some(u32::from_be_bytes(bytes))
}

/// Encode an exit code into a 4-byte payload.
pub fn encode_exit_code(code: i32) -> [u8; 4] {
    code.to_be_bytes()
}

/// Decode an exit code from a 4-byte payload.
pub fn decode_exit_code(payload: &[u8]) -> Option<i32> {
    if payload.len() < 4 {
        return None;
    }
    Some(i32::from_be_bytes([
        payload[0], payload[1], payload[2], payload[3],
    ]))
}

/// End-cause byte of a [`MSG_EXITED`] payload (#5732): the server closed the
/// link.
const END_CAUSE_REMOTE_CLOSED: u8 = 1;
/// End-cause byte: a read or write on the link failed.
const END_CAUSE_IO_ERROR: u8 = 2;
/// End-cause byte: the link timed out.
const END_CAUSE_TIMEOUT: u8 = 3;
/// End-cause byte: the session's device went away (#5783).
const END_CAUSE_DEVICE_GONE: u8 = 4;
/// End-cause byte: the shell exited with a status that is not known (#5995).
const END_CAUSE_SHELL_EXITED: u8 = 5;

/// End-cause byte: no cause (only written ahead of an exit-status byte).
const END_CAUSE_NONE: u8 = 0;
/// Exit-status byte of a [`MSG_EXITED`] payload (#5742): the exit code is the
/// process's real status, read from the backend.
const EXIT_STATUS_KNOWN: u8 = 1;

/// Encode a [`MSG_EXITED`] payload: the exit code (4 bytes BE), followed by
/// one end-cause byte when the backend knows why its link ended (#5732), and
/// by one exit-status byte when `exit_status` is the process's real status
/// (#5742). Without a status the code is `0`, as every daemon sent before.
///
/// Both bytes are pure extensions: a worker that predates them reads only the
/// first four bytes ([`decode_exit_code`]) and the cause byte, which is `0`
/// ("no cause", unknown to every worker) when only the status is known. A
/// payload without them (from an older daemon) decodes to no cause
/// ([`decode_end_cause`]) and no status ([`decode_exit_status`]).
pub fn encode_exit(exit_status: Option<i32>, end_cause: Option<SessionEndCause>) -> Vec<u8> {
    let mut payload = encode_exit_code(exit_status.unwrap_or(0)).to_vec();
    let cause = end_cause.map(|cause| match cause {
        SessionEndCause::RemoteClosed => END_CAUSE_REMOTE_CLOSED,
        SessionEndCause::IoError => END_CAUSE_IO_ERROR,
        SessionEndCause::Timeout => END_CAUSE_TIMEOUT,
        SessionEndCause::DeviceGone => END_CAUSE_DEVICE_GONE,
        SessionEndCause::ShellExited => END_CAUSE_SHELL_EXITED,
    });
    if cause.is_some() || exit_status.is_some() {
        payload.push(cause.unwrap_or(END_CAUSE_NONE));
    }
    if exit_status.is_some() {
        payload.push(EXIT_STATUS_KNOWN);
    }
    payload
}

/// Decode the process's real exit status from a [`MSG_EXITED`] payload (see
/// [`encode_exit`]), `None` when the daemon could not read one or predates
/// #5742 (its code is then always `0`).
pub fn decode_exit_status(payload: &[u8]) -> Option<i32> {
    match payload.get(5) {
        Some(&EXIT_STATUS_KNOWN) => decode_exit_code(payload),
        _ => None,
    }
}

/// Decode the end cause of a [`MSG_EXITED`] payload (see [`encode_exit`]).
/// `None` for a payload without the cause byte or with one this build does
/// not know.
pub fn decode_end_cause(payload: &[u8]) -> Option<SessionEndCause> {
    match *payload.get(4)? {
        END_CAUSE_REMOTE_CLOSED => Some(SessionEndCause::RemoteClosed),
        END_CAUSE_IO_ERROR => Some(SessionEndCause::IoError),
        END_CAUSE_TIMEOUT => Some(SessionEndCause::Timeout),
        END_CAUSE_DEVICE_GONE => Some(SessionEndCause::DeviceGone),
        END_CAUSE_SHELL_EXITED => Some(SessionEndCause::ShellExited),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn round_trip_empty_payload() {
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_READY, &[]).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_READY);
        assert!(frame.payload.is_empty());
    }

    #[test]
    fn round_trip_with_payload() {
        let data = b"hello world";
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_OUTPUT, data).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_OUTPUT);
        assert_eq!(frame.payload, data);
    }

    #[test]
    fn round_trip_input_message() {
        let data = b"ls -la\n";
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_INPUT, data).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_INPUT);
        assert_eq!(frame.payload, data);
    }

    #[test]
    fn round_trip_resize() {
        let payload = encode_resize(120, 40);
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_RESIZE, &payload).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_RESIZE);
        let (cols, rows) = decode_resize(&frame.payload).unwrap();
        assert_eq!(cols, 120);
        assert_eq!(rows, 40);
    }

    #[test]
    fn round_trip_exit_code() {
        let payload = encode_exit_code(42);
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_EXITED, &payload).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_EXITED);
        assert_eq!(decode_exit_code(&frame.payload), Some(42));
    }

    #[test]
    fn exit_payload_round_trips_each_end_cause() {
        for cause in [
            SessionEndCause::RemoteClosed,
            SessionEndCause::IoError,
            SessionEndCause::Timeout,
            SessionEndCause::DeviceGone,
            SessionEndCause::ShellExited,
        ] {
            let payload = encode_exit(None, Some(cause));
            let mut buf = Vec::new();
            write_frame(&mut buf, MSG_EXITED, &payload).unwrap();
            let frame = read_frame(&mut Cursor::new(&buf)).unwrap().unwrap();
            assert_eq!(decode_exit_code(&frame.payload), Some(0));
            assert_eq!(decode_end_cause(&frame.payload), Some(cause));
            assert_eq!(decode_exit_status(&frame.payload), None);
        }
    }

    #[test]
    fn exit_payload_without_a_cause_keeps_the_four_byte_shape() {
        // No cause, no status: byte-identical to the pre-#5732 payload.
        assert_eq!(encode_exit(None, None), encode_exit_code(0).to_vec());
        assert_eq!(decode_end_cause(&encode_exit_code(7)), None);
        // An unknown cause byte (a newer daemon) reads as no cause.
        let mut payload = encode_exit_code(7).to_vec();
        payload.push(0xEE);
        assert_eq!(decode_end_cause(&payload), None);
        assert_eq!(decode_exit_code(&payload), Some(7));
    }

    #[test]
    fn exit_payload_carries_the_real_exit_status() {
        // #5742: the shell's real status, with and without a cause.
        let payload = encode_exit(Some(3), None);
        assert_eq!(decode_exit_status(&payload), Some(3));
        assert_eq!(decode_exit_code(&payload), Some(3));
        assert_eq!(decode_end_cause(&payload), None);
        let payload = encode_exit(Some(0), Some(SessionEndCause::RemoteClosed));
        assert_eq!(decode_exit_status(&payload), Some(0));
        assert_eq!(
            decode_end_cause(&payload),
            Some(SessionEndCause::RemoteClosed)
        );
        let payload = encode_exit(Some(-1), None);
        assert_eq!(decode_exit_status(&payload), Some(-1));
    }

    #[test]
    fn exit_payload_from_an_older_daemon_has_no_exit_status() {
        // A pre-#5742 daemon always sent code 0: never read as a real status.
        assert_eq!(decode_exit_status(&encode_exit_code(0)), None);
        let mut with_cause = encode_exit_code(0).to_vec();
        with_cause.push(END_CAUSE_REMOTE_CLOSED);
        assert_eq!(decode_exit_status(&with_cause), None);
        // An unknown status byte (a newer daemon) reads as no status.
        let mut unknown = encode_exit_code(4).to_vec();
        unknown.extend([END_CAUSE_NONE, 0xEE]);
        assert_eq!(decode_exit_status(&unknown), None);
    }

    #[test]
    fn round_trip_negative_exit_code() {
        let payload = encode_exit_code(-1);
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_EXITED, &payload).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(decode_exit_code(&frame.payload), Some(-1));
    }

    #[test]
    fn round_trip_error_message() {
        let msg = "serial port disconnected";
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_ERROR, msg.as_bytes()).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_ERROR);
        assert_eq!(std::str::from_utf8(&frame.payload).unwrap(), msg);
    }

    #[test]
    fn eof_returns_none() {
        let buf: Vec<u8> = Vec::new();
        let mut cursor = Cursor::new(&buf);
        let result = read_frame(&mut cursor).unwrap();
        assert!(result.is_none());
    }

    #[test]
    fn multiple_frames() {
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_READY, &[]).unwrap();
        write_frame(&mut buf, MSG_OUTPUT, b"data1").unwrap();
        write_frame(&mut buf, MSG_OUTPUT, b"data2").unwrap();

        let mut cursor = Cursor::new(&buf);
        let f1 = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(f1.msg_type, MSG_READY);

        let f2 = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(f2.msg_type, MSG_OUTPUT);
        assert_eq!(f2.payload, b"data1");

        let f3 = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(f3.msg_type, MSG_OUTPUT);
        assert_eq!(f3.payload, b"data2");

        let f4 = read_frame(&mut cursor).unwrap();
        assert!(f4.is_none());
    }

    #[test]
    fn large_payload() {
        let data = vec![0xAB; 100_000];
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_BUFFER_REPLAY, &data).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_BUFFER_REPLAY);
        assert_eq!(frame.payload.len(), 100_000);
        assert!(frame.payload.iter().all(|&b| b == 0xAB));
    }

    #[test]
    fn round_trip_query_buffer() {
        // MSG_QUERY_BUFFER is an Agent→Daemon message with an empty payload.
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_QUERY_BUFFER, &[]).unwrap();

        let mut cursor = Cursor::new(&buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_QUERY_BUFFER);
        assert!(frame.payload.is_empty());
    }

    #[test]
    fn output_ack_round_trips() {
        assert_eq!(decode_output_ack(&65_536u32.to_be_bytes()), Some(65_536));
        assert_eq!(decode_output_ack(&[0, 1]), None);
    }

    #[test]
    fn decode_resize_too_short() {
        assert!(decode_resize(&[0, 1]).is_none());
    }

    #[test]
    fn decode_exit_code_too_short() {
        assert!(decode_exit_code(&[0, 1]).is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn async_round_trip() {
        let (client, server) = tokio::net::UnixStream::pair().unwrap();
        let (_, mut write_half) = client.into_split();
        let (mut read_half, _) = server.into_split();

        write_frame_async(&mut write_half, MSG_OUTPUT, b"async test")
            .await
            .unwrap();
        drop(write_half); // close writer so reader gets EOF after the frame

        let frame = read_frame_async(&mut read_half).await.unwrap().unwrap();
        assert_eq!(frame.msg_type, MSG_OUTPUT);
        assert_eq!(frame.payload, b"async test");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn async_eof_returns_none() {
        let (client, server) = tokio::net::UnixStream::pair().unwrap();
        drop(client); // immediately close
        let (mut read_half, _) = server.into_split();

        let result = read_frame_async(&mut read_half).await.unwrap();
        assert!(result.is_none());
    }

    /// The registry gives its reader a small per-connection frame ceiling so a
    /// peer cannot make it pre-allocate a large buffer. A length prefix above the
    /// cap must be rejected *before* any payload buffer is touched — here no
    /// payload bytes follow the header at all, so the reader can only reject
    /// pre-allocation.
    #[tokio::test]
    async fn capped_read_rejects_oversized_frame_before_allocation() {
        let cap: u32 = 64 * 1024;
        let mut buf = Vec::new();
        buf.push(MSG_OUTPUT);
        buf.extend_from_slice(&(cap + 1).to_be_bytes());
        // Deliberately no payload bytes: a reader that allocated first would hang
        // or read garbage; the size check must fire on the header alone.
        let mut cursor = Cursor::new(buf);
        let err = read_frame_async_capped(&mut cursor, cap)
            .await
            .expect_err("oversized frame must be rejected");
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }

    /// A frame at exactly the cap is accepted (off-by-one guard).
    #[tokio::test]
    async fn capped_read_accepts_a_frame_at_the_ceiling() {
        let cap: u32 = 8;
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_OUTPUT, &[0xABu8; 8]).unwrap();
        let mut cursor = Cursor::new(buf);
        let frame = read_frame_async_capped(&mut cursor, cap)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame.payload.len(), 8);
    }

    /// The mid-frame timeout only bounds a frame that has *started* arriving: a
    /// peer that writes one header byte then stalls is a local slowloris and must
    /// be dropped, not parked forever.
    #[tokio::test]
    async fn mid_frame_stall_trips_the_timeout() {
        let (mut client, mut server) = tokio::io::duplex(64);
        client.write_all(&[MSG_OUTPUT]).await.unwrap(); // one header byte, then stall
        let err = read_frame_async_capped_timeout(&mut server, 1024, Duration::from_millis(50))
            .await
            .expect_err("a stalled mid-frame read must time out");
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        drop(client); // keep the peer alive until after the timeout fired
    }

    /// A complete small frame passes the mid-frame timeout untouched — the
    /// timeout must never trip a healthy peer.
    #[tokio::test]
    async fn a_complete_frame_passes_the_mid_frame_timeout() {
        let (mut client, mut server) = tokio::io::duplex(64);
        write_frame_async(&mut client, MSG_OUTPUT, b"hi")
            .await
            .unwrap();
        let frame = read_frame_async_capped_timeout(&mut server, 1024, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame.msg_type, MSG_OUTPUT);
        assert_eq!(frame.payload, b"hi");
    }

    /// A clean disconnect between frames (no bytes in flight) is a normal EOF, not
    /// a timeout: an idle-but-connected worker that goes away must return
    /// `Ok(None)`, never a `TimedOut` error.
    #[tokio::test]
    async fn mid_frame_timeout_returns_none_on_clean_eof() {
        let (client, mut server) = tokio::io::duplex(64);
        drop(client);
        let result = read_frame_async_capped_timeout(&mut server, 1024, Duration::from_millis(50))
            .await
            .unwrap();
        assert!(result.is_none());
    }

    // ── partial frame header (#7730) ──────────────────────────────────

    /// A full, valid header announcing a 2-byte payload; the tests below feed
    /// a prefix of it.
    const SAMPLE_HEADER: [u8; HEADER_SIZE] = [MSG_OUTPUT, 0, 0, 0, 2];

    async fn read_capped(bytes: &[u8]) -> io::Result<Option<Frame>> {
        let mut reader = bytes;
        read_frame_async_capped(&mut reader, 1024).await
    }

    async fn read_timeout(bytes: &[u8]) -> io::Result<Option<Frame>> {
        let mut reader = bytes;
        read_frame_async_capped_timeout(&mut reader, 1024, Duration::from_secs(5)).await
    }

    /// A peer that sends 1 to 4 header bytes and then closes cut a frame off
    /// mid-header. Every reader must report that as the same `UnexpectedEof`
    /// error, never as a clean disconnect between frames.
    #[tokio::test]
    async fn a_partial_header_is_the_same_error_in_every_reader() {
        for n in 1..HEADER_SIZE {
            let input = &SAMPLE_HEADER[..n];

            let capped = read_capped(input)
                .await
                .expect_err("a partial header must not read as a clean EOF");
            let timeout = read_timeout(input)
                .await
                .expect_err("a partial header must not read as a clean EOF");
            let blocking = read_frame(&mut Cursor::new(input))
                .expect_err("a partial header must not read as a clean EOF");

            for err in [&capped, &timeout, &blocking] {
                assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof, "{n} header bytes");
            }
            assert_eq!(capped.to_string(), timeout.to_string(), "{n} header bytes");
            assert_eq!(capped.to_string(), blocking.to_string(), "{n} header bytes");
        }
    }

    /// No bytes at all is a clean disconnect in every reader.
    #[tokio::test]
    async fn zero_bytes_is_a_clean_disconnect_in_every_reader() {
        assert!(read_capped(&[]).await.unwrap().is_none());
        assert!(read_timeout(&[]).await.unwrap().is_none());
        assert!(read_frame(&mut Cursor::new(&[][..])).unwrap().is_none());
    }

    /// EOF right after a complete frame (a frame boundary) still reads as a
    /// disconnect: the frame comes through, then `Ok(None)`.
    #[tokio::test]
    async fn a_clean_eof_at_a_frame_boundary_is_a_disconnect() {
        let mut buf = Vec::new();
        write_frame(&mut buf, MSG_OUTPUT, b"hi").unwrap();

        let mut reader = &buf[..];
        let frame = read_frame_async_capped(&mut reader, 1024)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame.payload, b"hi");
        assert!(read_frame_async_capped(&mut reader, 1024)
            .await
            .unwrap()
            .is_none());

        let mut reader = &buf[..];
        let frame = read_frame_async_capped_timeout(&mut reader, 1024, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame.payload, b"hi");
        assert!(
            read_frame_async_capped_timeout(&mut reader, 1024, Duration::from_secs(5))
                .await
                .unwrap()
                .is_none()
        );

        let mut cursor = Cursor::new(&buf);
        assert_eq!(read_frame(&mut cursor).unwrap().unwrap().payload, b"hi");
        assert!(read_frame(&mut cursor).unwrap().is_none());
    }
}
