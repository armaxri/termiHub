//! Shared helpers for the app <-> agent wire fuzz targets (#7665).
//!
//! One checker per target; each panics on a property violation, which
//! libFuzzer reports as a crash:
//!
//! * [`ndjson_split`] — `LineSplitter` and `read_line_resumable` give the same
//!   lines however the input is chunked, and never allocate past their cap.
//! * [`desktop_parse_message`] — the desktop's JSON-RPC line parser.
//! * [`log_frame`] — the stderr log side-band classifies any line and
//!   round-trips every frame.
//! * [`agent_peek_consistency`] — the agent's request pre-parsers agree with
//!   jsonrpsee (`termihub_agent::io::wire_agreement`).
//! * [`daemon_frame`] — the session-daemon frame reader never allocates past
//!   its cap and round-trips every frame.

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::BTreeMap;
use std::future::Future;
use std::io;
use std::pin::{pin, Pin};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::task::{Context, Poll, Waker};

use arbitrary::Unstructured;
use serde_json::Value;
use termihub_agent::daemon::protocol as daemon;
use termihub_core::ipc::ndjson::{read_line_resumable, LineError, LineOutcome, LineSplitter};
use termihub_core::protocol::log_frame::{self as lf, LogFrame, StderrLine};
use tokio::io::{AsyncBufRead, AsyncRead, ReadBuf};

/// The desktop's JSON-RPC line parser, compiled from its source: the desktop
/// crate (Tauri) is far too heavy to link into a fuzz target, and this file
/// depends on `serde_json` alone.
#[path = "../../../../app/src-tauri/src/terminal/jsonrpc.rs"]
#[allow(dead_code)]
mod jsonrpc;

// ── Allocation probe ────────────────────────────────────────────────

/// The global allocator: [`System`], recording the largest single allocation
/// while armed by [`largest_allocation`].
pub struct Probe;

static ARMED: AtomicBool = AtomicBool::new(false);
static LARGEST: AtomicUsize = AtomicUsize::new(0);

fn record(size: usize) {
    if ARMED.load(Ordering::Relaxed) {
        LARGEST.fetch_max(size, Ordering::Relaxed);
    }
}

// SAFETY: every call is forwarded to `System` unchanged; the probe only reads
// the requested size.
unsafe impl GlobalAlloc for Probe {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        record(layout.size());
        // SAFETY: forwarded with the caller's layout.
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        record(layout.size());
        // SAFETY: forwarded with the caller's layout.
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: `ptr` came from `System` with this layout.
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        record(new_size);
        // SAFETY: `ptr` came from `System` with this layout.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static GLOBAL: Probe = Probe;

/// Run `f` and return its result with the largest single allocation it made.
/// The fuzz targets are single-threaded, so nothing else is measured.
pub fn largest_allocation<T>(f: impl FnOnce() -> T) -> (T, usize) {
    LARGEST.store(0, Ordering::Relaxed);
    ARMED.store(true, Ordering::Relaxed);
    let result = f();
    ARMED.store(false, Ordering::Relaxed);
    (result, LARGEST.load(Ordering::Relaxed))
}

// ── In-memory async I/O ─────────────────────────────────────────────

/// Drive a future that never waits (all I/O here is in memory).
pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut cx) {
            return output;
        }
    }
}

/// A reader that hands out `data` in chunks of the planned sizes (cycling the
/// plan), so a parser sees every split a real transport could produce.
pub struct Chunked<'a> {
    data: &'a [u8],
    plan: Vec<usize>,
    next: usize,
    /// End of the chunk being handed out.
    chunk_end: usize,
    pos: usize,
}

impl<'a> Chunked<'a> {
    /// `plan` holds chunk sizes; an empty plan (or a zero) means one byte.
    pub fn new(data: &'a [u8], plan: Vec<usize>) -> Self {
        Self {
            data,
            plan,
            next: 0,
            chunk_end: 0,
            pos: 0,
        }
    }

    /// The remaining chunks, in order.
    pub fn chunks(mut self) -> Vec<&'a [u8]> {
        let mut chunks = Vec::new();
        while self.pos < self.data.len() {
            self.start_chunk();
            chunks.push(&self.data[self.pos..self.chunk_end]);
            self.pos = self.chunk_end;
        }
        chunks
    }

    fn start_chunk(&mut self) {
        if self.pos < self.chunk_end {
            return;
        }
        let size = match self.plan.get(self.next % self.plan.len().max(1)) {
            Some(&size) => size.max(1),
            None => 1,
        };
        self.next += 1;
        self.chunk_end = (self.pos + size).min(self.data.len());
    }
}

impl AsyncRead for Chunked<'_> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.pos < self.data.len() {
            self.start_chunk();
            let take = (self.chunk_end - self.pos).min(buf.remaining());
            let start = self.pos;
            buf.put_slice(&self.data[start..start + take]);
            self.pos += take;
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncBufRead for Chunked<'_> {
    fn poll_fill_buf(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<&[u8]>> {
        let this = self.get_mut();
        if this.pos < this.data.len() {
            this.start_chunk();
        }
        Poll::Ready(Ok(&this.data[this.pos..this.chunk_end.max(this.pos)]))
    }

    fn consume(self: Pin<&mut Self>, amt: usize) {
        let this = self.get_mut();
        this.pos = (this.pos + amt).min(this.chunk_end.max(this.pos));
    }
}

/// Split the front of `data` into a chunk plan (sizes 1..=16) of up to
/// `max_chunks` entries, led by a count byte; the rest is the stream.
fn plan_and_stream(data: &[u8], max_chunks: usize) -> (Vec<usize>, &[u8]) {
    let Some((&count, rest)) = data.split_first() else {
        return (Vec::new(), data);
    };
    let count = usize::from(count) % (max_chunks + 1);
    let count = count.min(rest.len());
    let (plan, stream) = rest.split_at(count);
    (
        plan.iter().map(|&b| usize::from(b % 16) + 1).collect(),
        stream,
    )
}

// ── ndjson_split ────────────────────────────────────────────────────

/// Every line a splitter yields for `stream` fed as `chunks`, and what it
/// still buffers at the end.
/// `out` is allocated by the caller, outside any allocation measurement.
fn split_lines(
    max_len: usize,
    chunks: &[&[u8]],
    mut out: Vec<Result<String, LineError>>,
) -> (Vec<Result<String, LineError>>, usize) {
    let mut splitter = LineSplitter::with_max_len(max_len);
    for chunk in chunks {
        for line in splitter.push(chunk) {
            out.push(line);
        }
    }
    (out, splitter.buffered_len())
}

/// One `read_line_resumable` outcome, comparable.
#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Line(String),
    TooLarge,
    Error(io::ErrorKind),
}

/// Every outcome of `read_line_resumable` over `reader` until EOF or the
/// first error (which ends the agent's transport loop). `out` is allocated by
/// the caller, outside any allocation measurement.
fn resumable_lines(
    reader: &mut Chunked<'_>,
    max_len: usize,
    mut out: Vec<Outcome>,
) -> Vec<Outcome> {
    let mut pending = Vec::new();
    loop {
        match block_on(read_line_resumable(reader, &mut pending, max_len)) {
            Ok(LineOutcome::Line(line)) => out.push(Outcome::Line(line)),
            Ok(LineOutcome::TooLarge) => out.push(Outcome::TooLarge),
            Ok(LineOutcome::Eof) => return out,
            Err(e) => {
                out.push(Outcome::Error(e.kind()));
                return out;
            }
        }
    }
}

/// `data`: a cap byte, a chunk plan, then the stream.
pub fn ndjson_split(data: &[u8]) {
    let Some((&cap, rest)) = data.split_first() else {
        return;
    };
    let max_len = usize::from(cap % 64) + 1;
    let (plan, stream) = plan_and_stream(rest, 32);
    let max_chunk = plan.iter().copied().max().unwrap_or(1);
    let capacity = stream.len() + 1;

    // LineSplitter: one chunk vs the planned chunks.
    let whole = split_lines(max_len, &[stream], Vec::with_capacity(capacity));
    let chunks = Chunked::new(stream, plan.clone()).chunks();
    let out = Vec::with_capacity(capacity);
    let (chunked, largest) = largest_allocation(|| split_lines(max_len, &chunks, out));
    assert_eq!(
        whole, chunked,
        "LineSplitter (cap {max_len}) yields different lines when the input is chunked"
    );
    // The buffer holds at most the cap plus one chunk; Vec growth may double it.
    let bound = 2 * (max_len + max_chunk) + 64;
    assert!(
        largest <= bound,
        "LineSplitter (cap {max_len}, chunks <= {max_chunk}) allocated {largest} bytes"
    );
    for line in chunked.0.iter().flatten() {
        assert!(line.len() <= max_len, "a line over the cap was returned");
        assert!(!line.contains('\n'), "a returned line holds a newline");
    }

    // read_line_resumable: one chunk vs the planned chunks.
    let whole = resumable_lines(
        &mut Chunked::new(stream, vec![stream.len()]),
        max_len,
        Vec::with_capacity(capacity),
    );
    let mut reader = Chunked::new(stream, plan);
    let out = Vec::with_capacity(capacity);
    let (chunked, largest) = largest_allocation(|| resumable_lines(&mut reader, max_len, out));
    assert_eq!(
        whole, chunked,
        "read_line_resumable (cap {max_len}) reads different lines when the input is chunked"
    );
    let bound = 2 * max_len + 64;
    assert!(
        largest <= bound,
        "read_line_resumable (cap {max_len}) allocated {largest} bytes"
    );
}

// ── desktop_parse_message ───────────────────────────────────────────

/// Parse every line of `data` as the desktop parses agent stdout.
pub fn desktop_parse_message(data: &[u8]) {
    let mut splitter = LineSplitter::new();
    let mut lines: Vec<String> = splitter.push(data).flatten().collect();
    if let Ok(text) = std::str::from_utf8(data) {
        lines.push(text.to_owned());
    }
    for line in lines {
        check_desktop_message(&line);
    }
}

fn check_desktop_message(line: &str) {
    let Ok(message) = jsonrpc::parse_message(line) else {
        return;
    };
    let value: Value = serde_json::from_str(line).unwrap_or(Value::Null);
    let id = value.get("id");
    match message {
        jsonrpc::JsonRpcMessage::Response { id: read, .. }
        | jsonrpc::JsonRpcMessage::Error { id: read, .. } => {
            assert_eq!(
                id.and_then(Value::as_u64),
                Some(read),
                "the parsed id is not the line's: {line}"
            );
        }
        jsonrpc::JsonRpcMessage::Notification { method, .. } => {
            assert!(
                id.is_none(),
                "a line with an id parsed as a notification: {line}"
            );
            assert_eq!(
                value.get("method").and_then(Value::as_str),
                Some(method.as_str()),
                "the parsed method is not the line's: {line}"
            );
        }
    }
}

// ── log_frame ───────────────────────────────────────────────────────

/// Raw lines classify without panicking and every framed one round-trips;
/// structured frames survive encode -> parse unchanged.
pub fn log_frame(data: &[u8]) {
    let Some((&mode, rest)) = data.split_first() else {
        return;
    };
    if mode % 2 == 0 {
        let line = String::from_utf8_lossy(rest);
        if let StderrLine::Framed(frame) = lf::parse_line(&line) {
            assert_round_trips(&frame);
        }
        let _ = lf::is_secret_field(&line);
        let max = usize::from(mode);
        let cut = lf::truncate(line.clone().into_owned(), max);
        assert!(cut.len() <= max + '…'.len_utf8(), "truncate overshot");
        assert!(
            line.starts_with(cut.trim_end_matches('…')),
            "truncate is not a prefix"
        );
        return;
    }
    if let Ok(frame) = arb_frame(&mut Unstructured::new(rest)) {
        assert_round_trips(&frame);
    }
}

fn arb_frame(u: &mut Unstructured<'_>) -> arbitrary::Result<LogFrame> {
    Ok(LogFrame {
        ts: u.arbitrary()?,
        level: u.arbitrary()?,
        target: u.arbitrary()?,
        msg: u.arbitrary()?,
        cid: u.arbitrary()?,
        fields: u.arbitrary::<BTreeMap<String, String>>()?,
    })
}

fn assert_round_trips(frame: &LogFrame) {
    let line = lf::encode_line(frame);
    assert!(
        !line.contains('\n') && !line.contains('\r'),
        "an encoded frame spans lines: {line:?}"
    );
    for ending in ["", "\n", "\r\n"] {
        let parsed = lf::parse_line(&format!("{line}{ending}"));
        assert_eq!(
            parsed,
            StderrLine::Framed(frame.clone()),
            "a frame does not survive encode -> parse"
        );
    }
}

// ── agent_peek_consistency ──────────────────────────────────────────

/// `data` as a raw line, and as the choices of a rendered request.
pub fn agent_peek_consistency(data: &[u8]) {
    use termihub_agent::io::wire_agreement::{check_request_line, render_request};
    if let Ok(line) = std::str::from_utf8(data) {
        if let Err(disagreement) = check_request_line(line) {
            panic!("{disagreement}");
        }
    }
    let line = render_request(data);
    if let Err(disagreement) = check_request_line(&line) {
        panic!("{disagreement}");
    }
}

// ── daemon_frame ────────────────────────────────────────────────────

/// `data`: a cap byte, a chunk plan, then a frame stream.
pub fn daemon_frame(data: &[u8]) {
    let Some((&cap, rest)) = data.split_first() else {
        return;
    };
    let max_payload = u32::from(cap) * 4;
    let (plan, stream) = plan_and_stream(rest, 16);
    let mut reader = Chunked::new(stream, plan);
    let mut frames = Vec::with_capacity(stream.len() / 5 + 1);
    let (_, largest) = largest_allocation(|| {
        while let Ok(Some(frame)) =
            block_on(daemon::read_frame_async_capped(&mut reader, max_payload))
        {
            frames.push(frame);
        }
    });
    let bound = usize::try_from(max_payload).unwrap_or(usize::MAX) + 64;
    assert!(
        largest <= bound,
        "the frame reader (cap {max_payload}) allocated {largest} bytes"
    );
    for frame in frames {
        assert!(
            frame.payload.len() <= bound,
            "a frame over the cap was read"
        );
        let wire = daemon::encode_frame(frame.msg_type, &frame.payload);
        let again = block_on(daemon::read_frame_async_capped(
            &mut wire.as_slice(),
            max_payload,
        ));
        assert_eq!(
            again.ok().flatten().as_ref(),
            Some(&frame),
            "a frame does not survive encode -> read"
        );
        check_payload_codecs(&frame.payload);
    }
}

/// The payload decoders never panic, and what they read re-encodes to it.
fn check_payload_codecs(payload: &[u8]) {
    if let Some((cols, rows)) = daemon::decode_resize(payload) {
        assert_eq!(&daemon::encode_resize(cols, rows)[..], &payload[..4]);
    }
    let _ = daemon::decode_output_ack(payload);
    if let Some(code) = daemon::decode_exit_code(payload) {
        assert_eq!(&daemon::encode_exit_code(code)[..], &payload[..4]);
    }
    let status = daemon::decode_exit_status(payload);
    let cause = daemon::decode_end_cause(payload);
    let again = daemon::encode_exit(status, cause);
    assert_eq!(daemon::decode_exit_status(&again), status);
    assert_eq!(daemon::decode_end_cause(&again), cause);
}
