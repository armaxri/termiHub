//! Pure screen geometry for placing and finding windows (#7059).
//!
//! Everything here works in **physical** screen pixels, the unit Tauri reports
//! window and monitor rects in, and has no Tauri types, so the placement rules
//! are unit-testable without a display. The commands in
//! `crate::commands::window` read the live rects and feed them in.
//!
//! Used by the tab tear-off: find the termiHub window under the release point,
//! or place a window near that point while keeping it fully on one monitor.
//! Session restore (#7057) puts a window back at its saved rect, clamped onto
//! a monitor that is still connected.

/// A point in physical screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenPoint {
    pub x: i32,
    pub y: i32,
}

/// A rectangle in physical screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl ScreenRect {
    /// The exclusive right edge.
    pub fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    /// The exclusive bottom edge.
    pub fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    /// Whether `p` lies inside (left/top inclusive, right/bottom exclusive).
    pub fn contains(&self, p: ScreenPoint) -> bool {
        let (x, y) = (i64::from(p.x), i64::from(p.y));
        x >= i64::from(self.x) && x < self.right() && y >= i64::from(self.y) && y < self.bottom()
    }

    /// Squared distance from `p` to the nearest point of this rect (0 inside).
    pub fn distance_sq(&self, p: ScreenPoint) -> i64 {
        let (x, y) = (i64::from(p.x), i64::from(p.y));
        let dx = if x < i64::from(self.x) {
            i64::from(self.x) - x
        } else if x >= self.right() {
            x - (self.right() - 1)
        } else {
            0
        };
        let dy = if y < i64::from(self.y) {
            i64::from(self.y) - y
        } else if y >= self.bottom() {
            y - (self.bottom() - 1)
        } else {
            0
        };
        dx * dx + dy * dy
    }
}

/// One monitor: the area windows may occupy and its scale factor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorArea {
    /// The monitor's work area (excludes the menu bar, dock or taskbar).
    pub work_area: ScreenRect,
    /// Physical pixels per logical pixel on this monitor.
    pub scale_factor: f64,
}

/// Convert a point in a window's viewport (CSS / logical pixels) to physical
/// screen coordinates, given the viewport's physical screen origin and the
/// window's scale factor.
pub fn client_to_screen(
    viewport_origin: ScreenPoint,
    scale_factor: f64,
    client_x: f64,
    client_y: f64,
) -> ScreenPoint {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    ScreenPoint {
        x: saturate(f64::from(viewport_origin.x) + client_x * scale),
        y: saturate(f64::from(viewport_origin.y) + client_y * scale),
    }
}

fn saturate(v: f64) -> i32 {
    if v.is_nan() {
        0
    } else {
        v.round().clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
    }
}

/// The label of the first window in `windows` whose rect contains `point`,
/// skipping `exclude` (the window the drag started in).
///
/// `windows` should be in front-to-back order when the caller knows it; Tauri
/// exposes no z-order, so overlapping windows resolve to the first listed.
pub fn window_at_point<'a>(
    windows: &'a [(String, ScreenRect)],
    point: ScreenPoint,
    exclude: &str,
) -> Option<&'a str> {
    windows
        .iter()
        .find(|(label, rect)| label != exclude && rect.contains(point))
        .map(|(label, _)| label.as_str())
}

/// The monitor that contains `point`, or else the one nearest to it.
pub fn monitor_for_point(monitors: &[MonitorArea], point: ScreenPoint) -> Option<&MonitorArea> {
    monitors
        .iter()
        .find(|m| m.work_area.contains(point))
        .or_else(|| {
            monitors
                .iter()
                .min_by_key(|m| m.work_area.distance_sq(point))
        })
}

/// Fit `rect` fully inside `area`: shrink it to the area's size if larger, then
/// shift it so no edge sticks out.
pub fn clamp_rect_into(rect: ScreenRect, area: ScreenRect) -> ScreenRect {
    let width = rect.width.min(area.width);
    let height = rect.height.min(area.height);
    let max_x = area.right() - i64::from(width);
    let max_y = area.bottom() - i64::from(height);
    let x = i64::from(rect.x).clamp(i64::from(area.x), max_x);
    let y = i64::from(rect.y).clamp(i64::from(area.y), max_y);
    ScreenRect {
        // Both lie within `area`, whose edges are `i32`.
        x: x as i32,
        y: y as i32,
        width,
        height,
    }
}

/// Place a window of `size` so the pointer at `point` sits `grab` pixels in
/// from its top-left corner (over its tab strip), clamped fully onto the
/// monitor under the point (or the nearest one).
///
/// Returns the rect and the chosen monitor's scale factor, or `None` when no
/// monitor is known (the caller then leaves placement to the OS).
pub fn place_at_point(
    point: ScreenPoint,
    size: (u32, u32),
    grab: (i32, i32),
    monitors: &[MonitorArea],
) -> Option<(ScreenRect, f64)> {
    let monitor = monitor_for_point(monitors, point)?;
    let wanted = ScreenRect {
        x: point.x.saturating_sub(grab.0),
        y: point.y.saturating_sub(grab.1),
        width: size.0,
        height: size.1,
    };
    Some((
        clamp_rect_into(wanted, monitor.work_area),
        monitor.scale_factor,
    ))
}

/// Put a window back at its saved `rect` (#7057): on the monitor that holds
/// the rect's centre, or the nearest one when that monitor is gone, shrunk and
/// shifted so it lies fully on that monitor.
///
/// Returns the rect and the chosen monitor's scale factor, or `None` when no
/// monitor is known (the caller then leaves placement to the OS).
pub fn place_saved_rect(rect: ScreenRect, monitors: &[MonitorArea]) -> Option<(ScreenRect, f64)> {
    let centre = ScreenPoint {
        x: saturate(f64::from(rect.x) + f64::from(rect.width) / 2.0),
        y: saturate(f64::from(rect.y) + f64::from(rect.height) / 2.0),
    };
    let monitor = monitor_for_point(monitors, centre)?;
    Some((
        clamp_rect_into(rect, monitor.work_area),
        monitor.scale_factor,
    ))
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;
