use super::*;

use std::sync::Mutex as StdMutex;
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::subscriber::Interest;
use tracing::{Event, Metadata, Subscriber};

// ── escaping ─────────────────────────────────────────────────────────

#[test]
fn escape_keeps_printable_ascii_and_escapes_the_rest() {
    assert_eq!(escape_bytes(b"hello42"), "hello42");
    assert_eq!(escape_bytes(b"a\r\n\tb"), "a\\r\\n\\tb");
    assert_eq!(escape_bytes(b"\\"), "\\\\");
    assert_eq!(
        escape_bytes(&[0x00, 0x1b, 0x7f, 0xff]),
        "\\x00\\x1b\\x7f\\xff"
    );
    assert_eq!(escape_bytes(b""), "");
}

#[test]
fn escaped_output_is_at_most_four_chars_per_byte() {
    let all: Vec<u8> = (0..=255).collect();
    assert!(escape_bytes(&all).len() <= all.len() * 4);
}

// ── budget ───────────────────────────────────────────────────────────

const EARLY: Duration = Duration::from_millis(400);

#[test]
fn budget_shows_whole_small_chunks_with_offsets() {
    let mut b = Budget::default();
    assert_eq!(b.take(5, EARLY), Some(Take { offset: 0, show: 5 }));
    assert_eq!(b.take(3, EARLY), Some(Take { offset: 5, show: 3 }));
}

#[test]
fn budget_caps_the_shown_bytes() {
    let mut b = Budget::default();
    assert_eq!(
        b.take(MAX_TRACED_BYTES - 10, EARLY),
        Some(Take {
            offset: 0,
            show: MAX_TRACED_BYTES - 10
        })
    );
    // Only the rest of the byte budget is shown of the next chunk.
    assert_eq!(
        b.take(100, EARLY),
        Some(Take {
            offset: (MAX_TRACED_BYTES - 10) as u64,
            show: 10
        })
    );
    assert_eq!(
        b.take(1, EARLY),
        None,
        "nothing is shown once the budget is spent"
    );
}

#[test]
fn budget_shows_a_large_first_chunk_only_up_to_the_cap() {
    let mut b = Budget::default();
    assert_eq!(
        b.take(1 << 20, EARLY),
        Some(Take {
            offset: 0,
            show: MAX_TRACED_BYTES
        })
    );
}

#[test]
fn budget_caps_the_number_of_records() {
    let mut b = Budget::default();
    for i in 0..MAX_TRACED_CHUNKS {
        assert!(b.take(1, EARLY).is_some(), "record {i} is within the cap");
    }
    assert_eq!(b.take(1, EARLY), None);
}

#[test]
fn budget_shows_nothing_after_the_window_but_keeps_counting() {
    let mut b = Budget::default();
    assert_eq!(b.take(4, TRACE_WINDOW + Duration::from_millis(1)), None);
    // The offset of a later in-window record still counts the unseen bytes.
    assert_eq!(b.take(2, EARLY), Some(Take { offset: 4, show: 2 }));
}

#[test]
fn trace_closes_after_its_window() {
    let trace = SerialTrace::new("s".into(), Instant::now());
    assert!(trace.take(TracePoint::PortRead, 3, EARLY).is_some());
    assert!(trace
        .take(
            TracePoint::PortRead,
            3,
            TRACE_WINDOW + Duration::from_millis(1)
        )
        .is_none());
    assert!(trace.is_closed());
    assert!(
        trace.take(TracePoint::PortWrite, 3, EARLY).is_none(),
        "a closed trace stays closed"
    );
}

#[test]
fn trace_points_have_separate_budgets() {
    let trace = SerialTrace::new("s".into(), Instant::now());
    assert_eq!(
        trace
            .take(TracePoint::PortWrite, MAX_TRACED_BYTES, EARLY)
            .map(|t| t.show),
        Some(MAX_TRACED_BYTES)
    );
    assert_eq!(trace.take(TracePoint::PortWrite, 1, EARLY), None);
    assert_eq!(
        trace.take(TracePoint::PortRead, 4, EARLY),
        Some(Take { offset: 0, show: 4 })
    );
}

#[test]
fn trace_point_names_and_directions() {
    assert_eq!(TracePoint::PortWrite.name(), "core.port_write");
    assert_eq!(TracePoint::PortWrite.direction(), "in");
    assert_eq!(TracePoint::DesktopInputDropped.direction(), "in");
    assert_eq!(TracePoint::PortRead.direction(), "out");
    assert_eq!(TracePoint::DesktopPump.direction(), "out");
    assert_eq!(TracePoint::DesktopPump.index(), TracePoint::COUNT - 1);
}

// ── the switch and the records ───────────────────────────────────────

/// A subscriber that enables `debug` for the targets in `debug_targets` (or
/// every target when `blanket`), and keeps each event's fields as text.
#[derive(Default)]
struct Capture {
    debug_targets: Vec<&'static str>,
    blanket: bool,
    events: StdMutex<Vec<String>>,
}

impl Capture {
    fn named(targets: &[&'static str]) -> Self {
        Self {
            debug_targets: targets.to_vec(),
            ..Self::default()
        }
    }

    fn blanket() -> Self {
        Self {
            blanket: true,
            debug_targets: vec![SERIAL_TRACE_TARGET],
            ..Self::default()
        }
    }
}

struct Fields<'a>(&'a mut String);

impl Visit for Fields<'_> {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        let _ = write!(self.0, "{}={:?} ", field.name(), value);
    }
}

impl Subscriber for Capture {
    fn register_callsite(&self, _: &'static Metadata<'static>) -> Interest {
        // Ask per event: several tests install different captures.
        Interest::sometimes()
    }
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        if *metadata.level() <= tracing::Level::INFO {
            return true;
        }
        *metadata.level() == tracing::Level::DEBUG
            && (self.blanket || self.debug_targets.contains(&metadata.target()))
    }
    fn new_span(&self, _: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }
    fn record(&self, _: &Id, _: &Record<'_>) {}
    fn record_follows_from(&self, _: &Id, _: &Id) {}
    fn event(&self, event: &Event<'_>) {
        let mut text = String::new();
        event.record(&mut Fields(&mut text));
        self.events.lock().unwrap().push(text);
    }
    fn enter(&self, _: &Id) {}
    fn exit(&self, _: &Id) {}
}

fn with_capture<T>(capture: Capture, f: impl FnOnce() -> T) -> (T, Vec<String>) {
    let capture = Arc::new(capture);
    let out = tracing::subscriber::with_default(capture.clone(), f);
    let events = capture.events.lock().unwrap().clone();
    (out, events)
}

#[test]
fn trace_is_off_without_a_subscriber_asking_for_it() {
    let (trace, events) = with_capture(Capture::named(&[]), || SerialTrace::begin("s"));
    assert!(trace.is_none());
    assert!(events.is_empty());
}

#[test]
fn a_blanket_debug_level_does_not_turn_the_trace_on() {
    let (trace, _) = with_capture(Capture::blanket(), || SerialTrace::begin("s"));
    assert!(
        trace.is_none(),
        "serial input may hold passwords: debug alone is not enough"
    );
}

#[test]
fn naming_the_target_turns_the_trace_on_and_logs_escaped_bounded_bytes() {
    let (_, events) = with_capture(Capture::named(&[SERIAL_TRACE_TARGET]), || {
        let trace = SerialTrace::begin("/dev/ttyUSB0").expect("trace on");
        trace.record(TracePoint::PortWrite, b"hello1\r");
        trace.record(TracePoint::PortRead, &vec![b'x'; 1000]);
    });
    assert_eq!(events.len(), 2, "{events:?}");
    assert!(
        events[0].contains("point=\"core.port_write\""),
        "{}",
        events[0]
    );
    assert!(events[0].contains("dir=\"in\""));
    assert!(events[0].contains("session=/dev/ttyUSB0"));
    assert!(events[0].contains("len=7"));
    assert!(events[0].contains("bytes=hello1\\r"), "{}", events[0]);
    assert!(events[1].contains("len=1000"));
    assert!(events[1].contains(&format!("shown={MAX_TRACED_BYTES}")));
    assert!(
        events[1].len() < 600,
        "the record stays bounded: {}",
        events[1].len()
    );
}

/// #7509: a port reopened in place starts its first bytes over, so a hop that
/// keeps one trace for the whole session traces the reopen's bytes too.
#[test]
fn restart_opens_a_fresh_window_with_fresh_budgets() {
    let old = Instant::now()
        .checked_sub(TRACE_WINDOW + Duration::from_secs(1))
        .expect("monotonic clock far enough from its start");
    let trace = SerialTrace::new("s".into(), old);
    assert!(trace.is_closed(), "precondition: the window is over");
    assert!(
        !trace.record(TracePoint::PortRead, b"abc"),
        "nothing after it"
    );

    trace.restart();
    assert!(!trace.is_closed(), "a restarted trace is open again");
    assert!(trace.record(TracePoint::PortRead, b"abc"), "traced again");
    assert_eq!(
        trace.take(TracePoint::PortRead, 3, EARLY),
        Some(Take { offset: 3, show: 3 }),
        "the budget started over at the restart"
    );
}

/// #7509: the port's steps (open, reader up, queues after a write) are logged
/// with the tty's queue depths, so a Pi run tells where a lost echo went.
#[test]
fn port_steps_are_logged_with_their_queue_depths() {
    let (logged, events) = with_capture(Capture::named(&[SERIAL_TRACE_TARGET]), || {
        let trace = SerialTrace::begin("/dev/ttyUSB0").expect("trace on");
        trace.note("core.reader_start", None);
        let logged = trace.record(TracePoint::PortWrite, b"back1\r");
        trace.note_after_write(
            Duration::from_millis(250),
            Some(TtyQueueDepths {
                unread: 6,
                unsent: 0,
            }),
        );
        logged
    });
    assert!(logged, "an in-window write is logged");
    assert_eq!(events.len(), 3, "{events:?}");
    assert!(
        events[0].contains("point=\"core.reader_start\""),
        "{}",
        events[0]
    );
    assert!(
        !events[0].contains("unread="),
        "unknown depths are left out: {}",
        events[0]
    );
    assert!(
        events[2].contains("point=\"core.queues_after_write\""),
        "{}",
        events[2]
    );
    assert!(events[2].contains("after_write_ms=250"), "{}", events[2]);
    assert!(events[2].contains("unread=6"), "{}", events[2]);
    assert!(events[2].contains("unsent=0"), "{}", events[2]);
}

/// A step after the window is not logged.
#[test]
fn a_port_step_after_the_window_is_not_logged() {
    let old = Instant::now()
        .checked_sub(TRACE_WINDOW + Duration::from_secs(1))
        .expect("monotonic clock far enough from its start");
    let (_, events) = with_capture(Capture::named(&[SERIAL_TRACE_TARGET]), || {
        SerialTrace::new("s".into(), old).note("core.reader_start", None);
    });
    assert!(events.is_empty(), "{events:?}");
}

// ── registry ─────────────────────────────────────────────────────────

#[test]
fn registry_stays_empty_while_the_trace_is_off() {
    let registry = TraceRegistry::new();
    let (_, events) = with_capture(Capture::named(&[]), || {
        assert!(registry.begin("s").is_none());
        registry.record("s", TracePoint::WorkerInput, b"abc");
    });
    assert!(registry.is_empty());
    assert!(events.is_empty());
}

#[test]
fn registry_traces_only_begun_sessions() {
    let registry = TraceRegistry::new();
    let (_, events) = with_capture(Capture::named(&[SERIAL_TRACE_TARGET]), || {
        registry.begin("serial-1").expect("trace on");
        registry.record("serial-1", TracePoint::WorkerInput, b"abc");
        registry.record("shell-2", TracePoint::WorkerInput, b"secret");
    });
    assert_eq!(events.len(), 1, "{events:?}");
    assert!(events[0].contains("session=serial-1"));
}

#[test]
fn registry_restarting_a_session_replaces_it() {
    let registry = TraceRegistry::new();
    registry.insert(Arc::new(SerialTrace::new("s".into(), Instant::now())));
    registry.insert(Arc::new(SerialTrace::new("s".into(), Instant::now())));
    assert_eq!(registry.len(), 1);
}

#[test]
fn registry_is_bounded_and_prunes_closed_sessions() {
    let registry = TraceRegistry::new();
    for i in 0..(MAX_REGISTRY_SESSIONS + 10) {
        registry.insert(Arc::new(SerialTrace::new(format!("s{i}"), Instant::now())));
    }
    assert_eq!(registry.len(), MAX_REGISTRY_SESSIONS);
    assert!(registry.get("s0").is_none(), "the oldest is dropped");

    let old = Instant::now()
        .checked_sub(TRACE_WINDOW + Duration::from_secs(1))
        .expect("monotonic clock far enough from its start");
    let stale = TraceRegistry::new();
    stale.insert(Arc::new(SerialTrace::new("old".into(), old)));
    assert!(stale.get("old").is_none());
    assert!(stale.is_empty(), "a closed session is pruned on lookup");
}

#[test]
fn only_a_named_debug_or_trace_directive_requests_the_trace() {
    assert!(directive_requests_trace("info,serial_trace=debug"));
    assert!(directive_requests_trace(
        " russh=warn , serial_trace=TRACE "
    ));
    assert!(directive_requests_trace(
        "serial_trace=off,serial_trace=debug"
    ));
    assert!(!directive_requests_trace(
        "serial_trace=debug,serial_trace=info"
    ));
    assert!(!directive_requests_trace("debug"));
    assert!(!directive_requests_trace("trace,russh=warn"));
    assert!(!directive_requests_trace("info,serial_trace_other=debug"));
    assert!(!directive_requests_trace("info,serial_trace=info"));
    assert!(!directive_requests_trace(""));
}
