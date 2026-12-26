//! The IPC protocol spoken between the desktop and the RDP sidecar
//! (`termihub-rdp-helper`).
//!
//! The sidecar is a **separately-built** binary that links IronRDP (see #1747):
//! IronRDP's CredSSP crypto (`picky`/`sspi`) and `russh` pin mutually
//! incompatible RustCrypto pre-releases, and Cargo allows one version per crate
//! per lockfile, so the RDP decoder cannot live in the same build unit as the
//! SSH backend. The sidecar is a workspace-**excluded** crate with its own
//! `Cargo.lock`; the desktop spawns it per session and bridges it into the
//! shared #1680 remote-desktop layer over this protocol.
//!
//! ## Why the types are (almost) free
//!
//! Every payload the shared [`GraphicalBackend`](crate::connection::GraphicalBackend)
//! trait uses — [`FrameUpdate`],
//! [`CursorUpdate`],
//! [`InputEvent`],
//! [`GraphicalState`] — is already
//! `Serialize`/`Deserialize`, as is [`RdpConfig`]. The
//! two message enums below just wrap them, so both ends share one definition and
//! the wire format cannot drift.
//!
//! ## Wire format
//!
//! Length-prefixed frames: a little-endian `u32` byte length followed by that
//! many bytes of **MessagePack** ([`rmp_serde`]).
//!
//! MessagePack, not `bincode`: [`InputEvent`] is
//! an internally-tagged enum (`#[serde(tag = "kind")]`), which `bincode` cannot
//! deserialize — a non-self-describing format has no `deserialize_any`.
//! MessagePack is compact binary (frame `Vec<u8>` stays packed, unlike JSON's
//! number-array blow-up) *and* self-describing, so it round-trips the tagged
//! enum. (Deviation from the #1747 sketch, which proposed `bincode`; flagged in
//! the PR.)
//!
//! Transport is the child's **stdio** (host→sidecar over its stdin, sidecar→host
//! over its stdout); stderr carries the sidecar's logs. Credentials travel
//! **inside** [`HostMessage::Connect`] over stdin — never via argv or the
//! environment, where other local processes could read them.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::connection::{
    ClipboardImage, CursorUpdate, FrameUpdate, GraphicalState, InputEvent, MonitorRect,
    NegotiatedSecurity, RemoteClipboardFile,
};

use super::config::RdpConfig;

/// Hard cap on a single framed message, guarding against a corrupt or hostile
/// length prefix. A 4K-ish full-frame RGBA update is ~34 MiB; 128 MiB leaves
/// generous headroom while still refusing an absurd allocation.
pub const MAX_MESSAGE_BYTES: u32 = 128 * 1024 * 1024;

/// A message from the desktop **to** the sidecar (written to the sidecar's stdin).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HostMessage {
    /// Open the session. Carries the full connection config **including
    /// credentials** — this is why the transport is stdin, not argv/env.
    /// Always the first message; the sidecar ignores later `Connect`s.
    Connect(Box<RdpConfig>),
    /// A protocol-agnostic input event to forward to the remote.
    Input(InputEvent),
    /// Request a new session resolution in pixels. The sidecar renegotiates the
    /// remote resolution over the Display Control channel (#1755).
    Resize {
        /// Requested width in pixels.
        width: u16,
        /// Requested height in pixels.
        height: u16,
    },
    /// Push local clipboard text to the remote over the sidecar's CLIPRDR
    /// channel (#1756).
    SetClipboard(String),
    /// Fetch the bytes of one remote-copied clipboard file on demand — the paste
    /// gesture of the remote→host **delayed-rendering** path (#1793). `index` is
    /// the [`RemoteClipboardFile::index`] the sidecar surfaced via
    /// [`SidecarMessage::RemoteClipboardFiles`]; `request_id` correlates the
    /// streamed [`SidecarMessage::ClipboardFileChunk`] responses (or a
    /// [`SidecarMessage::ClipboardFileError`]) back to this request. The sidecar
    /// re-drives a chunked CLIPRDR `FileContentsRequest`, so the bytes are never
    /// buffered whole.
    FetchClipboardFile {
        /// Correlates the streamed chunk responses to this request.
        request_id: u64,
        /// Advertised index of the file to fetch (a surfaced `RemoteClipboardFile`).
        index: u32,
    },
    /// The host's verdict on a [`SidecarMessage::CertPrompt`] (#1767): whether to
    /// proceed with the untrusted server certificate. `remember` is consumed on
    /// the host side (it owns the persisted trust store); the sidecar only acts
    /// on `accept` — proceeding with the connection or aborting it.
    CertDecision {
        /// Proceed with the connection when `true`; abort it when `false`.
        accept: bool,
        /// Whether the host persisted the fingerprint for this host. Informational
        /// to the sidecar, which does not persist anything itself.
        remember: bool,
    },
    /// Ask the sidecar to tear the session down and exit.
    Disconnect,
    /// Push a local clipboard **image** to the remote over CLIPRDR.
    /// The sidecar re-validates it against the clipboard-image caps, advertises
    /// `CF_DIB`, and serves it as a DIB when the remote pastes. Dropped in
    /// view-only sessions. Appended (never reordered) for wire compatibility.
    SetClipboardImage(ClipboardImage),
    /// Replace the session's monitor layout at runtime (#3696). The monitors are
    /// an already-normalized [`MonitorLayout`](crate::connection::MonitorLayout)
    /// in desktop coordinates (primary at the origin); the sidecar sends them as
    /// one Display Control monitor-layout PDU. Appended (never reordered) for
    /// wire compatibility.
    SetMonitorLayout(Vec<MonitorRect>),
    /// [`Resize`](Self::Resize) with the client's display scale (#6928): the
    /// sidecar sends `scale_percent` as the monitor's desktop scale factor, so
    /// the server scales its UI to the HiDPI resolution instead of showing tiny
    /// text. Appended (never reordered) for wire compatibility.
    ResizeScaled {
        /// Requested width in pixels.
        width: u16,
        /// Requested height in pixels.
        height: u16,
        /// The client's display scale in percent (100 = no scaling).
        scale_percent: u32,
    },
}

/// A message from the sidecar **to** the desktop (written to the sidecar's stdout).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum SidecarMessage {
    /// A lifecycle transition (connecting → authenticating → active → …). The
    /// desktop mirrors it onto the shared session state where relevant.
    State(GraphicalState),
    /// A decoded framebuffer update to blit onto the shared canvas.
    Frame(FrameUpdate),
    /// A cursor position / shape update.
    Cursor(CursorUpdate),
    /// Remote clipboard text, decoded from the sidecar's CLIPRDR channel (#1756).
    Clipboard(String),
    /// The remote copied files to its clipboard; this surfaces the sanitized file
    /// **list** (names, sizes, indices) to the host so it can offer them for a
    /// local paste without fetching any bytes yet — the remote→host
    /// **delayed-rendering** path (#1793). The host pulls a file's bytes only on a
    /// real paste via [`HostMessage::FetchClipboardFile`]. Only emitted when
    /// clipboard file transfer is opted in and the host advertised delayed-render
    /// support; otherwise the sidecar keeps eagerly downloading into the shared
    /// folder (#1765).
    RemoteClipboardFiles(Vec<RemoteClipboardFile>),
    /// One streamed chunk of a remote-clipboard file the host requested via
    /// [`HostMessage::FetchClipboardFile`] (#1793). Chunks arrive in order at
    /// increasing `position`; `last` marks the final chunk (a zero-length `data`
    /// with `last` set denotes an empty file). Each chunk is at most the CLIPRDR
    /// streaming chunk size (8 MiB), so neither end buffers the whole file.
    ClipboardFileChunk {
        /// The [`HostMessage::FetchClipboardFile::request_id`] this chunk answers.
        request_id: u64,
        /// Byte offset of this chunk within the file.
        position: u64,
        /// The chunk's bytes (empty only for an empty final chunk).
        data: Vec<u8>,
        /// Whether this is the final chunk of the file.
        last: bool,
    },
    /// A remote-clipboard file fetch failed (unknown/withdrawn index, a directory
    /// index, or a CLIPRDR read error) — terminates the
    /// [`HostMessage::FetchClipboardFile`] identified by `request_id` (#1793).
    ClipboardFileError {
        /// The [`HostMessage::FetchClipboardFile::request_id`] that failed.
        request_id: u64,
        /// Human-readable reason, for logs.
        message: String,
    },
    /// The server presented an untrusted certificate and the sidecar needs an
    /// interactive trust decision (#1767). The sidecar blocks the connect until
    /// the host replies with [`HostMessage::CertDecision`] (or a timeout aborts
    /// it). `subject`/`issuer` are best-effort context for the prompt; the
    /// `fingerprint` (SHA-256 of the server public key) is the identity the host
    /// keys its trust store on.
    CertPrompt {
        /// SHA-256 fingerprint of the server public key (`sha256:AB:CD:…`).
        fingerprint: String,
        /// Certificate subject, when available.
        subject: Option<String>,
        /// Certificate issuer, when available.
        issuer: Option<String>,
        /// The server the certificate belongs to when the sidecar followed a
        /// Server Redirection to it (#5137); the host keys its trust store on
        /// this name instead of the connection's host. Absent for the
        /// connection's own host.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        host: Option<String>,
        /// The server that sent the session on to `host`, when `host` is a
        /// redirect target (#8475): the prompt says which server redirected
        /// the user. Absent for the connection's own host. Context only; trust
        /// still keys on `host` and the fingerprint.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        redirected_from: Option<String>,
        /// Which redirection of the session reached `host`, counted from 1
        /// (#8475). Absent for the connection's own host.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        redirect_hop: Option<u32>,
    },
    /// A fatal error; the sidecar exits after sending it.
    Error(String),
    /// The **typed** reason the session is about to end fatally (#3390). The
    /// sidecar sends it immediately before the terminal [`Error`](Self::Error)
    /// so the desktop can tell a rejected credential (never worth an
    /// auto-reconnect) from a transport / negotiation failure — the RDP
    /// negotiation runs asynchronously inside the sidecar, after the desktop's
    /// `connect()` already returned, so this is the only place that signal can
    /// travel.
    ///
    /// **Append-only compatibility.** This variant is new; the enum is never
    /// reordered. An older desktop cannot decode it, treats the undecodable
    /// frame like any read error and ends the session — exactly its behavior on
    /// the `Error` it would otherwise have read. A newer desktop talking to an
    /// older sidecar simply never receives it and keeps today's behavior.
    Failure {
        /// What kind of failure ended the session.
        kind: SidecarFailureKind,
        /// Human-readable detail, for logs and the error overlay.
        message: String,
    },
    /// The remote copied an **image**: its `CF_DIB` / `CF_DIBV5`
    /// clipboard data, converted to top-down RGBA and already checked against
    /// the clipboard-image caps by the sidecar (the desktop re-validates).
    /// Appended (never reordered) for wire compatibility.
    ClipboardImage(ClipboardImage),
    /// The security protocol the server selected in the X.224 negotiation
    /// (#9119), sent once per hop before the logon starts. In Auto mode a
    /// server may pick plain TLS, which skips CredSSP: the host's Test then
    /// does not claim the credentials were checked. Appended (never reordered)
    /// for wire compatibility.
    Security(NegotiatedSecurity),
}

/// Classification carried by [`SidecarMessage::Failure`] (#3390).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SidecarFailureKind {
    /// The server rejected the credentials: a CredSSP / NLA logon failure, or a
    /// server logon / access error reported through an `ERRINFO` code. Retrying
    /// with the same credentials can never succeed.
    Auth,
    /// The session could not be established for any other reason (TCP / TLS /
    /// X.224 negotiation, a refused certificate, an unsupported desktop size).
    Connect,
    /// The TCP connect or the X.224 / TLS / CredSSP negotiation did not finish
    /// within the connect timeout (#4320, #4401): the host is firewalled, or a
    /// peer accepted TCP but never spoke RDP. Retryable, like
    /// [`Connect`](Self::Connect). Appended (never reordered) for wire
    /// compatibility.
    Timeout,
    /// The server ended the session on purpose (#4321): a remote logoff, an
    /// administrator disconnect, or any other graceful server-side end that is
    /// not a logon rejection. Not retried. Appended for wire compatibility —
    /// an older desktop cannot decode it and takes its ordinary read-error exit.
    ServerClosed,
    /// The server sent data the client cannot process, or a server-driven
    /// deactivation-reactivation failed without a transport error (#4509).
    /// Maps to the shared terminal protocol error. Appended for wire
    /// compatibility.
    Protocol,
    /// The host answered but refused the TCP connection — nothing listens on
    /// the RDP port (#5380). A typed [`Connect`](Self::Connect) refinement so
    /// the desktop can show the same "Connection refused" heading a terminal
    /// tab does. Appended for wire compatibility.
    Refused,
    /// No route to the host or its network (#5380): the host is offline, or a
    /// VPN / network link is down. Appended for wire compatibility.
    Unreachable,
    /// The host name could not be resolved (#5380). Appended for wire
    /// compatibility.
    Dns,
    /// The user rejected the server certificate in the trust prompt (#6590).
    /// Not a fault a retry fixes: reconnecting re-opens the prompt. Appended
    /// for wire compatibility.
    CertificateRejected,
    /// The TLS upgrade of the RDP connection failed (#6590): the server's TLS
    /// handshake broke off or the two sides could not agree on TLS. Appended
    /// for wire compatibility.
    Tls,
    /// The server refused the security protocols the connection's Security
    /// setting offered (#7108): its X.224 Negotiation Failure (for example
    /// `HYBRID_REQUIRED_BY_SERVER` when only TLS was offered, or
    /// `SSL_NOT_ALLOWED_BY_SERVER` from a server that only does Standard RDP
    /// Security). The message carries the server's failure code. Appended for
    /// wire compatibility.
    SecurityUnsupported,
}

/// Serialize `msg` and write it as one length-prefixed MessagePack frame.
///
/// Flushes so the peer sees the frame promptly — the interactive session would
/// stall otherwise.
pub async fn write_message<W, T>(writer: &mut W, msg: &T) -> std::io::Result<()>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let body = rmp_serde::to_vec_named(msg).map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("encode failed: {e}"),
        )
    })?;
    let len = u32::try_from(body.len()).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "message exceeds u32 length",
        )
    })?;
    if len > MAX_MESSAGE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "message exceeds MAX_MESSAGE_BYTES",
        ));
    }
    writer.write_all(&len.to_le_bytes()).await?;
    writer.write_all(&body).await?;
    writer.flush().await?;
    Ok(())
}

/// Read one length-prefixed MessagePack frame and deserialize it into `T`.
///
/// Returns an [`UnexpectedEof`](std::io::ErrorKind::UnexpectedEof) error when the
/// peer closes the pipe — the caller treats that as "session ended". A length
/// prefix over [`MAX_MESSAGE_BYTES`] is rejected before any allocation.
pub async fn read_message<R, T>(reader: &mut R) -> std::io::Result<T>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len_buf = [0u8; 4];
    reader.read_exact(&mut len_buf).await?;
    let len = u32::from_le_bytes(len_buf);
    if len > MAX_MESSAGE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("framed message length {len} exceeds MAX_MESSAGE_BYTES"),
        ));
    }
    let mut body = vec![0u8; len as usize];
    reader.read_exact(&mut body).await?;
    decode_body(&body)
}

fn decode_body<T: DeserializeOwned>(body: &[u8]) -> std::io::Result<T> {
    rmp_serde::from_slice(body).map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("decode failed: {e}"),
        )
    })
}

/// Bytes pulled from the pipe per read by [`MessageReader`].
const READ_CHUNK: usize = 16 * 1024;

/// A cancel-safe framed reader for one direction of the IPC pipe.
///
/// [`read_message`] is **not** cancel-safe: it is two `read_exact` calls, so if
/// its future is dropped mid-message (another `tokio::select!` branch won), the
/// bytes it already consumed are lost and every later frame is misaligned — the
/// next "length prefix" is message body, read as an absurd length (#4042).
///
/// `MessageReader` keeps partially-received frames in its own buffer, and only
/// awaits [`AsyncReadExt::read`], which is cancel-safe. So
/// [`next`](Self::next) can be a `select!` branch: dropping it loses nothing,
/// and the next call resumes where the last one stopped.
pub struct MessageReader<R> {
    reader: R,
    buf: Vec<u8>,
    chunk: Box<[u8]>,
}

impl<R: AsyncRead + Unpin> MessageReader<R> {
    /// Wrap `reader`. Nothing may read from `reader` directly afterwards: bytes
    /// buffered here would be skipped.
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            buf: Vec::new(),
            chunk: vec![0u8; READ_CHUNK].into_boxed_slice(),
        }
    }

    /// Read the next length-prefixed MessagePack frame, like [`read_message`]
    /// (same errors), but cancel-safe.
    pub async fn next<T: DeserializeOwned>(&mut self) -> std::io::Result<T> {
        loop {
            if let Some(len_bytes) = self.buf.get(..4) {
                let len =
                    u32::from_le_bytes([len_bytes[0], len_bytes[1], len_bytes[2], len_bytes[3]]);
                if len > MAX_MESSAGE_BYTES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("framed message length {len} exceeds MAX_MESSAGE_BYTES"),
                    ));
                }
                let end = 4 + len as usize;
                if self.buf.len() >= end {
                    let msg = decode_body(&self.buf[4..end]);
                    self.buf.drain(..end);
                    return msg;
                }
            }
            // The only await point. `read` is cancel-safe, and the received bytes
            // are appended synchronously after it completes.
            let n = self.reader.read(&mut self.chunk).await?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            self.buf.extend_from_slice(&self.chunk[..n]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::{CursorShape, DirtyRect};
    use std::time::Duration;

    /// Round-trip any message pair through the framed reader/writer over an
    /// in-memory duplex pipe — the loopback that stands in for the real stdio
    /// boundary in unit tests.
    async fn round_trip_host(msg: HostMessage) -> HostMessage {
        let (mut a, mut b) = tokio::io::duplex(1024 * 1024);
        write_message(&mut a, &msg).await.unwrap();
        drop(a);
        read_message::<_, HostMessage>(&mut b).await.unwrap()
    }

    async fn round_trip_sidecar(msg: SidecarMessage) -> SidecarMessage {
        let (mut a, mut b) = tokio::io::duplex(1024 * 1024);
        write_message(&mut a, &msg).await.unwrap();
        drop(a);
        read_message::<_, SidecarMessage>(&mut b).await.unwrap()
    }

    #[tokio::test]
    async fn connect_round_trips_with_credentials() {
        let cfg = RdpConfig {
            host: "host.example".to_string(),
            username: "admin".to_string(),
            password: "hunter2".to_string(),
            domain: "CORP".to_string(),
            security_mode: "nla".to_string(),
            ..Default::default()
        };
        let out = round_trip_host(HostMessage::Connect(Box::new(cfg))).await;
        match out {
            HostMessage::Connect(cfg) => {
                assert_eq!(cfg.host, "host.example");
                assert_eq!(cfg.password, "hunter2");
                assert_eq!(cfg.domain, "CORP");
            }
            other => panic!("expected Connect, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn monitor_layout_round_trips() {
        let monitors = vec![
            MonitorRect {
                primary: true,
                ..MonitorRect::new(0, 0, 1920, 1080)
            },
            MonitorRect::new(-1280, -56, 1280, 1024),
        ];
        let out = round_trip_host(HostMessage::SetMonitorLayout(monitors.clone())).await;
        assert_eq!(out, HostMessage::SetMonitorLayout(monitors));
    }

    #[tokio::test]
    async fn scaled_resize_round_trips() {
        // #6928: the HiDPI display scale crosses to the sidecar with the size.
        let msg = HostMessage::ResizeScaled {
            width: 2400,
            height: 1600,
            scale_percent: 200,
        };
        assert_eq!(round_trip_host(msg.clone()).await, msg);
    }

    #[tokio::test]
    async fn input_event_internally_tagged_enum_round_trips() {
        // This is the case that rules out bincode: InputEvent is
        // `#[serde(tag = "kind")]`, so the codec must be self-describing.
        for ev in [
            InputEvent::Key {
                code: "Enter".to_string(),
                pressed: true,
                keysym: None,
            },
            InputEvent::Pointer {
                x: 10,
                y: 20,
                buttons: 0b101,
            },
            InputEvent::Wheel {
                x: 1,
                y: 2,
                delta_x: 0.0,
                delta_y: -3.5,
            },
        ] {
            let out = round_trip_host(HostMessage::Input(ev.clone())).await;
            assert_eq!(out, HostMessage::Input(ev));
        }
    }

    #[tokio::test]
    async fn frame_update_round_trips_pixels_intact() {
        let frame = FrameUpdate {
            width: 2,
            height: 1,
            rects: vec![DirtyRect {
                x: 0,
                y: 0,
                width: 2,
                height: 1,
                data: vec![1, 2, 3, 4, 5, 6, 7, 8],
                jpeg: None,
            }],
        };
        let out = round_trip_sidecar(SidecarMessage::Frame(frame.clone())).await;
        assert_eq!(out, SidecarMessage::Frame(frame));
    }

    #[tokio::test]
    async fn cursor_and_state_round_trip() {
        let cursor = SidecarMessage::Cursor(CursorUpdate {
            x: 5,
            y: 6,
            visible: true,
            shape: Some(CursorShape {
                width: 1,
                height: 1,
                hotspot_x: 0,
                hotspot_y: 0,
                data: vec![9, 8, 7, 6],
            }),
        });
        assert_eq!(round_trip_sidecar(cursor.clone()).await, cursor);

        let state = SidecarMessage::State(GraphicalState::Active);
        assert_eq!(round_trip_sidecar(state.clone()).await, state);
    }

    #[tokio::test]
    async fn typed_failure_round_trips() {
        for kind in [
            SidecarFailureKind::Auth,
            SidecarFailureKind::Connect,
            SidecarFailureKind::Timeout,
            SidecarFailureKind::ServerClosed,
            SidecarFailureKind::Protocol,
            SidecarFailureKind::Refused,
            SidecarFailureKind::Unreachable,
            SidecarFailureKind::Dns,
            SidecarFailureKind::CertificateRejected,
            SidecarFailureKind::Tls,
            SidecarFailureKind::SecurityUnsupported,
        ] {
            let msg = SidecarMessage::Failure {
                kind,
                message: "logon failure".to_string(),
            };
            assert_eq!(round_trip_sidecar(msg.clone()).await, msg);
        }
    }

    /// The pre-#3390 `SidecarMessage` shape: an older desktop's decoder.
    #[derive(Debug, PartialEq, Deserialize, Serialize)]
    enum LegacySidecarMessage {
        State(GraphicalState),
        Error(String),
    }

    /// Append-only compatibility (#3390): an older desktop cannot decode the new
    /// `Failure` frame, so its reader takes the ordinary read-error exit — the
    /// same session end as the `Error` it used to get. Frames an older sidecar
    /// sends still decode on the newer desktop.
    #[tokio::test]
    async fn failure_frame_degrades_to_a_read_error_on_an_older_desktop() {
        let (mut w, mut r) = tokio::io::duplex(1024 * 1024);
        write_message(
            &mut w,
            &SidecarMessage::Failure {
                kind: SidecarFailureKind::Auth,
                message: "denied".to_string(),
            },
        )
        .await
        .unwrap();
        let err = read_message::<_, LegacySidecarMessage>(&mut r)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);

        write_message(&mut w, &LegacySidecarMessage::Error("boom".to_string()))
            .await
            .unwrap();
        let got = read_message::<_, SidecarMessage>(&mut r).await.unwrap();
        assert_eq!(got, SidecarMessage::Error("boom".to_string()));
    }

    #[tokio::test]
    async fn multiple_frames_stream_over_one_pipe() {
        // The framing must delimit back-to-back messages on a single stream.
        let (mut w, mut r) = tokio::io::duplex(1024 * 1024);
        let msgs = vec![
            SidecarMessage::State(GraphicalState::Connecting),
            SidecarMessage::State(GraphicalState::Active),
            SidecarMessage::Error("boom".to_string()),
        ];
        for m in &msgs {
            write_message(&mut w, m).await.unwrap();
        }
        drop(w);
        for expected in &msgs {
            let got = read_message::<_, SidecarMessage>(&mut r).await.unwrap();
            assert_eq!(&got, expected);
        }
        // Pipe drained → EOF.
        let eof = read_message::<_, SidecarMessage>(&mut r).await;
        assert_eq!(eof.unwrap_err().kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[tokio::test]
    async fn cert_prompt_and_decision_round_trip() {
        // The interactive cert-trust handshake (#1767) must survive the framed
        // codec in both directions.
        let prompt = SidecarMessage::CertPrompt {
            fingerprint: "sha256:AB:CD:EF".to_string(),
            subject: Some("CN=host.example".to_string()),
            issuer: None,
            host: None,
            redirected_from: None,
            redirect_hop: None,
        };
        assert_eq!(round_trip_sidecar(prompt.clone()).await, prompt);
        // A followed redirection names the server the certificate is for (#5137).
        let redirected = SidecarMessage::CertPrompt {
            fingerprint: "sha256:AB:CD:EF".to_string(),
            subject: None,
            issuer: None,
            host: Some("rdsh2.example.com".to_string()),
            redirected_from: Some("broker.example.com".to_string()),
            redirect_hop: Some(2),
        };
        assert_eq!(round_trip_sidecar(redirected.clone()).await, redirected);

        for decision in [
            HostMessage::CertDecision {
                accept: true,
                remember: true,
            },
            HostMessage::CertDecision {
                accept: false,
                remember: false,
            },
        ] {
            assert_eq!(round_trip_host(decision.clone()).await, decision);
        }
    }

    #[tokio::test]
    async fn remote_clipboard_files_round_trip() {
        // The surfaced remote-copied file list (#1793) must survive the framed
        // codec, including a nested relative path and an unknown-size entry.
        let msg = SidecarMessage::RemoteClipboardFiles(vec![
            RemoteClipboardFile {
                name: "report.pdf".to_string(),
                relative_path: None,
                size: Some(1234),
                is_dir: false,
                index: 0,
            },
            RemoteClipboardFile {
                name: "nested.txt".to_string(),
                relative_path: Some("dir/sub".to_string()),
                size: None,
                is_dir: false,
                index: 2,
            },
        ]);
        assert_eq!(round_trip_sidecar(msg.clone()).await, msg);
    }

    #[tokio::test]
    async fn fetch_clipboard_file_and_chunk_round_trip() {
        let fetch = HostMessage::FetchClipboardFile {
            request_id: 7,
            index: 3,
        };
        assert_eq!(round_trip_host(fetch.clone()).await, fetch);

        let chunk = SidecarMessage::ClipboardFileChunk {
            request_id: 7,
            position: 8,
            data: vec![9, 8, 7, 6, 5],
            last: true,
        };
        assert_eq!(round_trip_sidecar(chunk.clone()).await, chunk);

        let err = SidecarMessage::ClipboardFileError {
            request_id: 7,
            message: "unknown index".to_string(),
        };
        assert_eq!(round_trip_sidecar(err.clone()).await, err);
    }

    #[tokio::test]
    async fn clipboard_image_round_trips_both_ways() {
        let image = ClipboardImage::new(2, 1, vec![1, 2, 3, 255, 4, 5, 6, 128]).unwrap();
        let host = HostMessage::SetClipboardImage(image.clone());
        assert_eq!(round_trip_host(host.clone()).await, host);
        let sidecar = SidecarMessage::ClipboardImage(image);
        assert_eq!(round_trip_sidecar(sidecar.clone()).await, sidecar);
    }

    #[tokio::test]
    async fn negotiated_security_round_trips() {
        for security in [NegotiatedSecurity::CredSsp, NegotiatedSecurity::Tls] {
            let msg = SidecarMessage::Security(security);
            assert_eq!(round_trip_sidecar(msg.clone()).await, msg);
        }
    }

    #[test]
    fn a_max_size_clipboard_image_fits_one_ipc_frame() {
        // Worst case for MessagePack: every byte ≥ 0x80 costs two bytes. An image
        // at the byte cap must still fit one frame, or the sidecar's write would
        // fail and end the session.
        let side = 2896; // 2896² × 4 ≈ 31.99 MiB, just under the byte cap.
        let len = crate::connection::check_clipboard_image_size(side, side).unwrap();
        let image = ClipboardImage::new(side, side, vec![0xFF; len as usize]).unwrap();
        let body = rmp_serde::to_vec_named(&SidecarMessage::ClipboardImage(image)).unwrap();
        assert!(body.len() as u64 <= u64::from(MAX_MESSAGE_BYTES));
    }

    #[tokio::test]
    async fn oversized_length_prefix_is_rejected_without_allocating() {
        let mut buf: Vec<u8> = Vec::new();
        buf.extend_from_slice(&(MAX_MESSAGE_BYTES + 1).to_le_bytes());
        let mut cursor = std::io::Cursor::new(buf);
        let err = read_message::<_, SidecarMessage>(&mut cursor)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    /// Encode `msg` as one length-prefixed wire frame.
    async fn frame(msg: &HostMessage) -> Vec<u8> {
        let mut out = Vec::new();
        write_message(&mut out, msg).await.unwrap();
        out
    }

    #[tokio::test]
    async fn message_reader_reads_back_to_back_and_split_frames() {
        let a = HostMessage::Resize {
            width: 800,
            height: 600,
        };
        let b = HostMessage::SetMonitorLayout(vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1024,
            height: 768,
            primary: true,
            scale: 100,
        }]);
        let mut bytes = frame(&a).await;
        bytes.extend(frame(&b).await);
        let (mut tx, rx) = tokio::io::duplex(1024);
        let mut reader = MessageReader::new(rx);
        // One byte at a time: every frame boundary and prefix split is hit.
        let writer = tokio::spawn(async move {
            for byte in bytes {
                tx.write_all(&[byte]).await.unwrap();
            }
        });
        assert_eq!(reader.next::<HostMessage>().await.unwrap(), a);
        assert_eq!(reader.next::<HostMessage>().await.unwrap(), b);
        writer.await.unwrap();
        let err = reader.next::<HostMessage>().await.unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::UnexpectedEof);
    }

    /// #4042: the sidecar `select!`s the host read against server traffic. A
    /// read dropped mid-frame must not lose the bytes it already took, or the
    /// stream desyncs and the session ends ("framed message length ... exceeds").
    #[tokio::test]
    async fn message_reader_survives_being_cancelled_mid_frame() {
        let msg = HostMessage::Resize {
            width: 1920,
            height: 1080,
        };
        let bytes = frame(&msg).await;
        let (first, rest) = bytes.split_at(6); // the prefix plus part of the body
        let (mut tx, rx) = tokio::io::duplex(1024);
        let mut reader = MessageReader::new(rx);

        tx.write_all(first).await.unwrap();
        // Cancel a read that has consumed the partial frame (it cannot finish).
        let cancelled =
            tokio::time::timeout(Duration::from_millis(50), reader.next::<HostMessage>()).await;
        assert!(cancelled.is_err(), "a partial frame must not complete");

        tx.write_all(rest).await.unwrap();
        assert_eq!(reader.next::<HostMessage>().await.unwrap(), msg);
    }

    #[tokio::test]
    async fn message_reader_rejects_an_oversized_length_prefix() {
        let bytes = (MAX_MESSAGE_BYTES + 1).to_le_bytes().to_vec();
        let mut reader = MessageReader::new(std::io::Cursor::new(bytes));
        let err = reader.next::<SidecarMessage>().await.unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }
}
