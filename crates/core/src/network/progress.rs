//! Throttled "N of total" progress for the long network runs (#9210).
//!
//! A ping sweep streams only the hosts that answer, so without a separate
//! count a quiet network looks stuck. A port scan streams every probe but
//! never said how many there are. [`ProgressTicker`] counts finished probes
//! and reports a [`NetworkProgress`] at most every [`PROGRESS_INTERVAL`]:
//! once at the start (`0 of total`), then while probes finish, and always for
//! the last probe, so the final `total of total` is never swallowed by the
//! throttle.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::types::NetworkProgress;

/// The [`ToolEvent`](crate::tool::ToolEvent) kind a progress report streams
/// as. It only means something live: a collected one-shot `tool.run` leaves it
/// out, so its response stays what an older desktop parses.
pub const PROGRESS_EVENT_KIND: &str = "progress";

/// The shortest gap between two progress reports.
pub const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// Counts finished probes and reports them, throttled, through a callback.
pub struct ProgressTicker {
    total: u32,
    done: AtomicU32,
    interval: Duration,
    /// When the last report went out and what it said. Reports are sent while
    /// this lock is held, so they arrive in order and never count backwards.
    last: Mutex<(Option<Instant>, u32)>,
    emit: Box<dyn Fn(NetworkProgress) + Send + Sync>,
}

impl ProgressTicker {
    /// A ticker for `total` probes reporting through `emit`, at most every
    /// [`PROGRESS_INTERVAL`].
    pub fn new(total: u32, emit: impl Fn(NetworkProgress) + Send + Sync + 'static) -> Self {
        Self::with_interval(total, PROGRESS_INTERVAL, emit)
    }

    /// A ticker with a custom throttle interval (tests use zero or a long one).
    pub fn with_interval(
        total: u32,
        interval: Duration,
        emit: impl Fn(NetworkProgress) + Send + Sync + 'static,
    ) -> Self {
        Self {
            total,
            done: AtomicU32::new(0),
            interval,
            last: Mutex::new((None, 0)),
            emit: Box::new(emit),
        }
    }

    /// Report `0 of total`, so the total is known before the first probe ends.
    /// A run with nothing to do reports nothing.
    pub fn start(&self) {
        if self.total == 0 {
            return;
        }
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        *last = (Some(Instant::now()), 0);
        (self.emit)(NetworkProgress {
            done: 0,
            total: self.total,
        });
    }

    /// Count one finished probe and report it when the throttle allows, or
    /// when it was the last one.
    pub fn tick(&self) {
        let done = self.done.fetch_add(1, Ordering::Relaxed).saturating_add(1);
        let finished = done >= self.total;
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        let due = match last.0 {
            Some(at) => at.elapsed() >= self.interval,
            None => true,
        };
        if !(due || finished) {
            return;
        }
        // Another probe may have finished since this one counted; report the
        // newest count, and never one lower than already reported.
        let current = self.done.load(Ordering::Relaxed).min(self.total);
        if current <= last.1 && last.0.is_some() {
            return;
        }
        *last = (Some(Instant::now()), current);
        (self.emit)(NetworkProgress {
            done: current,
            total: self.total,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn collect(
        interval: Duration,
        total: u32,
    ) -> (ProgressTicker, Arc<Mutex<Vec<NetworkProgress>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let ticker =
            ProgressTicker::with_interval(total, interval, move |p| sink.lock().unwrap().push(p));
        (ticker, seen)
    }

    #[test]
    fn start_reports_zero_of_total() {
        let (ticker, seen) = collect(Duration::from_secs(60), 5);
        ticker.start();
        assert_eq!(
            *seen.lock().unwrap(),
            vec![NetworkProgress { done: 0, total: 5 }]
        );
    }

    #[test]
    fn an_empty_run_reports_nothing() {
        let (ticker, seen) = collect(Duration::ZERO, 0);
        ticker.start();
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn throttle_skips_middle_ticks_but_never_the_last() {
        let (ticker, seen) = collect(Duration::from_secs(60), 4);
        ticker.start();
        for _ in 0..4 {
            ticker.tick();
        }
        assert_eq!(
            *seen.lock().unwrap(),
            vec![
                NetworkProgress { done: 0, total: 4 },
                NetworkProgress { done: 4, total: 4 },
            ]
        );
    }

    #[test]
    fn zero_interval_reports_every_tick_in_order() {
        let (ticker, seen) = collect(Duration::ZERO, 3);
        ticker.start();
        for _ in 0..3 {
            ticker.tick();
        }
        let done: Vec<u32> = seen.lock().unwrap().iter().map(|p| p.done).collect();
        assert_eq!(done, vec![0, 1, 2, 3]);
    }
}
