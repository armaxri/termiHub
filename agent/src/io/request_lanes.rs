//! Which request may start now (#7343).
//!
//! The transport loop used to serve requests one at a time. One slow request
//! — a `connection.create` waiting for the user's one-time code, a write to
//! a session that stopped taking input — then kept every later request
//! waiting: keys typed into the other terminals of the agent, resizes, file
//! listings, new tabs.
//!
//! [`RequestLanes`] holds the requests read but not yet started, in arrival
//! order, and hands out the ones that may run beside what is in flight:
//!
//! - **One resource, one lane.** Requests that name the same session, forward
//!   stream, monitored host or tool run ([`Route::Resource`]) run one at a
//!   time, in the order they were read. Input to a session and the bytes of
//!   a forward stream so reach their target in the order they were sent.
//! - **One lane for the rest.** Requests that name no resource
//!   ([`Route::General`]: the saved-connection store, files, services,
//!   tunnels, settings, listings) run one at a time, in order, as before.
//! - **Independent requests** ([`Route::Independent`]: `connection.create`,
//!   `tool.run`) run beside anything.
//! - **A request that concerns the whole agent** ([`Route::Alone`]:
//!   `initialize`, `agent.shutdown`, a line that cannot be read) starts when
//!   everything read before it has finished, and nothing read after it
//!   starts until it has.
//!
//! Both bounds are fixed: at most [`MAX_IN_FLIGHT`] requests run, and at most
//! [`MAX_PENDING`] are held (running or waiting) before the loop stops
//! reading. A line is at most 1 MiB, so the lanes hold what the loop's
//! read-ahead held before.

use std::collections::{HashSet, VecDeque};

use super::in_flight::{RequestScope, Route};

/// The most requests held at once, running or waiting. Past it the loop
/// stops reading until one finishes: the one in flight plus the 256 lines
/// read ahead of the serial loop.
pub(super) const MAX_PENDING: usize = 257;

/// The most requests that run at once.
pub(super) const MAX_IN_FLIGHT: usize = 64;

/// A request read from the desktop, waiting to start.
pub(super) struct Waiting {
    pub(super) line: String,
    pub(super) scope: RequestScope,
}

/// The requests read but not finished.
#[derive(Default)]
pub(super) struct RequestLanes {
    /// Read but not started, in arrival order.
    waiting: VecDeque<Waiting>,
    /// The lanes with a request in flight.
    busy: HashSet<Route>,
    /// How many requests are in flight.
    running: usize,
    /// Whether the request in flight runs alone.
    alone: bool,
    /// Whether something changed since the last scan found nothing to start.
    changed: bool,
}

impl RequestLanes {
    /// Queue a request behind everything read before it.
    pub(super) fn push(&mut self, line: String, scope: RequestScope) {
        self.waiting.push_back(Waiting { line, scope });
        self.changed = true;
    }

    /// How many requests are held, running or waiting.
    pub(super) fn pending(&self) -> usize {
        self.waiting.len() + self.running
    }

    /// Whether nothing is running or waiting.
    pub(super) fn is_idle(&self) -> bool {
        self.pending() == 0
    }

    /// Take the oldest waiting request that may start now and count it as in
    /// flight. `None` when none may; call again after [`push`](Self::push) or
    /// [`finished`](Self::finished).
    pub(super) fn start_next(&mut self) -> Option<Waiting> {
        if !self.changed {
            return None;
        }
        let Some(index) = self.startable() else {
            self.changed = false;
            return None;
        };
        let next = self.waiting.remove(index)?;
        self.running += 1;
        match next.scope.route() {
            Route::Alone => self.alone = true,
            Route::Independent => {}
            lane => {
                self.busy.insert(lane.clone());
            }
        }
        Some(next)
    }

    /// The request that ran on `route` finished.
    pub(super) fn finished(&mut self, route: &Route) {
        self.running = self.running.saturating_sub(1);
        match route {
            Route::Alone => self.alone = false,
            Route::Independent => {}
            lane => {
                self.busy.remove(lane);
            }
        }
        self.changed = true;
    }

    /// The position of the oldest waiting request that may start now.
    fn startable(&self) -> Option<usize> {
        if self.alone || self.running >= MAX_IN_FLIGHT {
            return None;
        }
        // Lanes with an older request still waiting: order within a lane.
        let mut behind: HashSet<&Route> = HashSet::new();
        for (index, waiting) in self.waiting.iter().enumerate() {
            match waiting.scope.route() {
                // After everything read before it; nothing passes it.
                Route::Alone => return (index == 0 && self.running == 0).then_some(index),
                Route::Independent => return Some(index),
                lane => {
                    if !self.busy.contains(lane) && !behind.contains(lane) {
                        return Some(index);
                    }
                    behind.insert(lane);
                }
            }
        }
        None
    }
}

#[cfg(test)]
#[path = "request_lanes_tests.rs"]
mod tests;
