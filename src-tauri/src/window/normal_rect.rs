//! The rect each window had before it was maximized (#7329).
//!
//! A maximized window's live rect is the whole screen. Saving that with
//! `maximized: true` made a restored window come back maximized over a
//! screen-sized normal rect: un-maximizing it gave a full-screen-sized window
//! instead of the size the user had before. The saved geometry now keeps the
//! last rect the window had while it was neither maximized nor fullscreen, and
//! the restore puts that back before it maximizes.
//!
//! Neither Tauri nor the platforms give that rect on request everywhere
//! (Windows has `rcNormalPosition`; macOS has nothing), so it is tracked from
//! the window's own move and resize events ([`NormalRects::observe`]).
//!
//! One wrinkle: macOS animates a zoom, and reports the growing window as not
//! maximized until the animation ends. A rect therefore only counts once the
//! window **rested** at it for [`SETTLE`]; the frames seen just before a
//! maximize are dropped. The tracker has no Tauri types and takes the time as
//! an argument, so the rules are unit-tested without a display.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::workspace::config::WorkspaceWindowGeometry;

/// How long a window must keep a rect before it counts as one it rested at.
/// Longer than the macOS zoom animation (about 0.3 s), short next to the
/// debounced save.
pub const SETTLE: Duration = Duration::from_millis(400);

/// What a window was doing when its geometry was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Observed {
    /// An ordinary, restorable window rect.
    Normal,
    /// Maximized (zoomed): the rect is the work area.
    Maximized,
    /// Fullscreen: the rect is the whole monitor.
    Fullscreen,
}

/// A window's earlier rects: the last one it rested at, and the newest one.
#[derive(Debug, Clone, Copy, Default)]
struct Tracked {
    /// The last rect the window is known to have rested at.
    rested: Option<WorkspaceWindowGeometry>,
    /// The newest normal rect and when it was seen; not trusted until it is
    /// [`SETTLE`] old.
    latest: Option<(WorkspaceWindowGeometry, Instant)>,
}

impl Tracked {
    /// Move `latest` to `rested` once the window stayed at it long enough.
    fn settle(&mut self, now: Instant) {
        if let Some((rect, seen)) = self.latest {
            if now.saturating_duration_since(seen) >= SETTLE {
                self.rested = Some(rect);
                self.latest = None;
            }
        }
    }
}

/// The pre-maximize rect of every open window, by window label.
#[derive(Debug, Default)]
pub struct NormalRects {
    windows: Mutex<HashMap<String, Tracked>>,
}

impl NormalRects {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<String, Tracked>) -> T) -> T {
        // A poisoned lock only means another thread panicked mid-update; the
        // map of plain rects is still usable.
        let mut guard = self.windows.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }

    /// Record what window `label` looked like at `now` (a move or resize).
    pub fn observe(
        &self,
        label: &str,
        geometry: WorkspaceWindowGeometry,
        state: Observed,
        now: Instant,
    ) {
        self.with(|windows| {
            let tracked = windows.entry(label.to_string()).or_default();
            tracked.settle(now);
            match state {
                Observed::Normal => {
                    if geometry.width == 0 || geometry.height == 0 {
                        return;
                    }
                    let rect = WorkspaceWindowGeometry {
                        maximized: false,
                        ..geometry
                    };
                    if tracked.rested.is_none() && tracked.latest.is_none() {
                        // The window's first rect: nothing earlier to prefer.
                        tracked.rested = Some(rect);
                    } else {
                        tracked.latest = Some((rect, now));
                    }
                }
                // What is still unsettled here are the frames of the
                // animation that led to this state, not a rect to return to.
                Observed::Maximized | Observed::Fullscreen => tracked.latest = None,
            }
        });
    }

    /// The restore just put window `label` at `geometry`: that is its normal
    /// rect, whatever it does next (it may be maximized in the same breath).
    pub fn seed(&self, label: &str, geometry: WorkspaceWindowGeometry) {
        if geometry.width == 0 || geometry.height == 0 {
            return;
        }
        self.with(|windows| {
            windows.insert(
                label.to_string(),
                Tracked {
                    rested: Some(WorkspaceWindowGeometry {
                        maximized: false,
                        ..geometry
                    }),
                    latest: None,
                },
            );
        });
    }

    /// The last rect window `label` rested at while not maximized, if any.
    pub fn last_normal(&self, label: &str, now: Instant) -> Option<WorkspaceWindowGeometry> {
        self.with(|windows| {
            let tracked = windows.get_mut(label)?;
            tracked.settle(now);
            tracked.rested
        })
    }

    /// Window `label` closed: drop its rects.
    pub fn forget(&self, label: &str) {
        self.with(|windows| {
            windows.remove(label);
        });
    }

    /// How many windows are tracked (for the leak test).
    #[cfg(test)]
    pub fn tracked(&self) -> usize {
        self.with(|windows| windows.len())
    }
}

/// The geometry to save for a window whose live geometry is `live`: a
/// maximized window keeps its `maximized` flag but saves the rect it had
/// before (`last_normal`), so un-maximizing after a restore gives that size
/// back. Without a known earlier rect, and for any other window, it is `live`.
pub fn geometry_to_save(
    live: WorkspaceWindowGeometry,
    last_normal: Option<WorkspaceWindowGeometry>,
) -> WorkspaceWindowGeometry {
    match last_normal {
        Some(normal) if live.maximized => WorkspaceWindowGeometry {
            maximized: true,
            ..normal
        },
        _ => live,
    }
}

#[cfg(test)]
#[path = "normal_rect_tests.rs"]
mod tests;
