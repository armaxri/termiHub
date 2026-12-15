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
//! a monitor that is still connected with its whole frame, title bar included
//! (#7287). Only the invisible resize border Windows counts into the outer
//! rect may stick out of the work area (#7329).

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

/// A positive, finite scale factor (1 for a bad one).
fn sane_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

/// The window frame (title bar and borders) around the content: the outer
/// size minus the inner size, in physical pixels at `scale`.
///
/// The saved rect is the outer top-left corner plus the **inner** size, so the
/// restore needs the frame to know how much room the whole window takes
/// (#7287). The scale it was measured at lets it be resized for a monitor with
/// a different scale factor.
///
/// On Windows the outer rect also counts an **invisible** resize border on the
/// left, right and bottom (about 8 px at 100 %): a window whose visible frame
/// is flush with the left screen edge reports `x = -8`. `border` is that
/// border's width, so the restore can let exactly it overhang the work area
/// (#7329). It is 0 where the platform has none.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowFrame {
    pub width: u32,
    pub height: u32,
    /// The invisible resize border on the left, right and bottom, which
    /// `width` and `height` include. 0 on macOS and Linux.
    pub border: u32,
    /// The scale factor `width`, `height` and `border` were measured at.
    pub scale: f64,
}

impl WindowFrame {
    /// No frame: an undecorated window.
    pub const NONE: WindowFrame = WindowFrame {
        width: 0,
        height: 0,
        border: 0,
        scale: 1.0,
    };

    /// `value`, measured at this frame's scale, in physical pixels at `scale`.
    fn rescale(self, value: u32, scale: f64) -> u32 {
        let (from, to) = (sane_scale(self.scale), sane_scale(scale));
        if (from - to).abs() < f64::EPSILON {
            return value;
        }
        (f64::from(value) * to / from)
            .round()
            .min(f64::from(u32::MAX)) as u32
    }

    /// The frame in physical pixels on a monitor at `scale`.
    pub fn at_scale(self, scale: f64) -> (u32, u32) {
        (
            self.rescale(self.width, scale),
            self.rescale(self.height, scale),
        )
    }

    /// The invisible resize border in physical pixels on a monitor at `scale`.
    pub fn border_at_scale(self, scale: f64) -> u32 {
        self.rescale(self.border, scale)
    }
}

/// The frame of the platform's standard decorated window, in logical pixels
/// (`scale` 1): the fallback when the live window reports none (#7287).
///
/// - macOS: the 28 pt title bar; the window has no side or bottom border.
/// - Windows: the 31 px caption plus the invisible resize borders
///   `outer_size` counts (8 px left, right and bottom; `border`).
/// - Linux: a typical server-side or GTK title bar.
#[cfg(target_os = "macos")]
pub const FALLBACK_FRAME: WindowFrame = WindowFrame {
    width: 0,
    height: 28,
    border: 0,
    scale: 1.0,
};
#[cfg(target_os = "windows")]
pub const FALLBACK_FRAME: WindowFrame = WindowFrame {
    width: 16,
    height: 39,
    border: 8,
    scale: 1.0,
};
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub const FALLBACK_FRAME: WindowFrame = WindowFrame {
    width: 0,
    height: 37,
    border: 0,
    scale: 1.0,
};

// Every platform's standard window has a title bar.
const _: () = assert!(FALLBACK_FRAME.height > 0);

/// Whether a live window whose outer size equals its inner size really has no
/// frame (the nightly's macOS runner, #7287 follow-up).
///
/// - macOS: the outer size is the `NSWindow` frame and the inner size its
///   content view, both read straight from AppKit, so a zero difference is a
///   measurement. Adding the 28 pt fallback there moved a window that fit.
/// - Windows: the outer size is `GetWindowRect`, always read from the window.
/// - Linux: GTK caches both sizes from configure events and cannot see a
///   server-side title bar, so a zero difference often means "not known".
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub const ZERO_FRAME_IS_MEASURED: bool = true;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub const ZERO_FRAME_IS_MEASURED: bool = false;

/// The frame of a live window from its physical `outer` and `inner` sizes at
/// `scale` (#7287).
///
/// An undecorated window has no frame. A decorated window whose sizes cannot
/// be read gets `fallback` sized for `scale` instead. So does one that reports
/// no title bar at all (some Linux window managers, or a window not mapped
/// yet), unless `zero_is_measured` says the platform measures the frame
/// reliably ([`ZERO_FRAME_IS_MEASURED`]): then the measured (empty) frame is
/// used, so a window that fits is never moved.
///
/// `fallback` also says whether the platform has an invisible resize border
/// (`fallback.border > 0`, Windows): the measured frame's border is then half
/// of what the outer rect is wider than the inner one (#7329).
pub fn window_frame(
    outer: Option<(u32, u32)>,
    inner: Option<(u32, u32)>,
    scale: f64,
    decorated: bool,
    zero_is_measured: bool,
    fallback: WindowFrame,
) -> WindowFrame {
    let scale = sane_scale(scale);
    if !decorated {
        return WindowFrame {
            scale,
            ..WindowFrame::NONE
        };
    }
    match (outer, inner) {
        (Some((ow, oh)), Some((iw, ih))) if oh > ih || zero_is_measured => {
            let width = ow.saturating_sub(iw);
            WindowFrame {
                width,
                height: oh.saturating_sub(ih),
                border: if fallback.border > 0 { width / 2 } else { 0 },
                scale,
            }
        }
        _ => {
            let (width, height) = fallback.at_scale(scale);
            WindowFrame {
                width,
                height,
                border: fallback.border_at_scale(scale),
                scale,
            }
        }
    }
}

/// `area` grown by `border` on the left, right and bottom: where a window's
/// outer rect may lie when its invisible resize border is allowed to overhang
/// (#7329). The top is left alone: the title bar has no such border.
fn grow_by_border(area: ScreenRect, border: u32) -> ScreenRect {
    ScreenRect {
        x: area.x.saturating_sub_unsigned(border),
        y: area.y,
        width: area.width.saturating_add(border.saturating_mul(2)),
        height: area.height.saturating_add(border),
    }
}

/// Put a window back at its saved `rect` (#7057): on the monitor that holds
/// the window's centre, or the nearest one when that monitor is gone, shrunk
/// and shifted so its **whole outer frame** (title bar included, #7287) lies
/// in that monitor's work area. Only the frame's invisible resize border
/// (Windows, [`WindowFrame::border`]) may stick out on the left, right and
/// bottom, so a window snapped to a screen half or sitting on the taskbar comes
/// back to the pixel instead of 8 px inwards and shorter (#7329).
///
/// `rect` is the saved form: the outer top-left corner plus the inner size,
/// and so is the result. The frame is added to the inner size, the outer rect
/// is fitted into the work area, and the frame is taken off again. A window
/// that already fits is returned unchanged, so a restored window never creeps
/// from one restart to the next.
///
/// Returns the rect and the chosen monitor's scale factor, or `None` when no
/// monitor is known (the caller then leaves placement to the OS).
pub fn place_saved_rect(
    rect: ScreenRect,
    frame: WindowFrame,
    monitors: &[MonitorArea],
) -> Option<(ScreenRect, f64)> {
    let outer_of = |(fw, fh): (u32, u32)| ScreenRect {
        width: rect.width.saturating_add(fw),
        height: rect.height.saturating_add(fh),
        ..rect
    };
    // The monitor under the outer rect's centre, with the frame as measured.
    let measured = outer_of((frame.width, frame.height));
    let centre = ScreenPoint {
        x: saturate(f64::from(measured.x) + f64::from(measured.width) / 2.0),
        y: saturate(f64::from(measured.y) + f64::from(measured.height) / 2.0),
    };
    let monitor = monitor_for_point(monitors, centre)?;
    let (fw, fh) = frame.at_scale(monitor.scale_factor);
    let area = grow_by_border(
        monitor.work_area,
        frame.border_at_scale(monitor.scale_factor),
    );
    let outer = clamp_rect_into(outer_of((fw, fh)), area);
    Some((
        ScreenRect {
            width: outer.width.saturating_sub(fw).max(1),
            height: outer.height.saturating_sub(fh).max(1),
            ..outer
        },
        monitor.scale_factor,
    ))
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;
