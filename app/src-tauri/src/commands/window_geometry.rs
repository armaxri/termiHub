//! Window geometry persistence (#7057).
//!
//! The last session and saved workspaces record where each window was and how
//! big it was. Saving reads the live geometry when the layouts are collected
//! ([`read_window_geometry`]); restoring places a spawned window through
//! [`placement_for_saved`] and moves the calling (main) window through
//! [`restore_window_geometry`]. Either way the saved rect is clamped onto a
//! monitor that is still connected by the pure
//! [`crate::window::geometry::place_saved_rect`], with the whole outer frame
//! (title bar included) inside the work area (#7287); only the invisible
//! resize border Windows counts into the outer rect may overhang it (#7329).
//!
//! A maximized window is saved with the rect it had **before** it was
//! maximized (#7329), tracked from its move and resize events
//! ([`track_window_geometry`]), so un-maximizing after a restore gives the
//! earlier size back.

use std::sync::LazyLock;
use std::time::Instant;

use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::commands::window_drop::{monitor_areas, WindowPlacement};
use crate::window::geometry::{
    place_saved_rect, window_frame, ScreenRect, WindowFrame, FALLBACK_FRAME, ZERO_FRAME_IS_MEASURED,
};
use crate::window::normal_rect::{
    geometry_to_save, restore_steps, NormalRects, Observed, RestoreStep, ZOOM_IS_A_FRAME,
};
use crate::workspace::config::WorkspaceWindowGeometry;

/// Each open window's pre-maximize rect (#7329). Process-wide: a window label
/// is unique for the life of the process, and entries go when the window is
/// destroyed ([`forget_window_geometry`]).
static NORMAL_RECTS: LazyLock<NormalRects> = LazyLock::new(NormalRects::default);

/// The live rect of `window` (outer corner, inner size) with its maximized
/// flag, or `None` when it is minimized or hidden or cannot be read.
fn live_geometry(window: &WebviewWindow) -> Option<WorkspaceWindowGeometry> {
    if window.is_minimized().unwrap_or(true) || !window.is_visible().unwrap_or(false) {
        return None;
    }
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(WorkspaceWindowGeometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized: window.is_maximized().unwrap_or(false),
    })
}

/// Note where `window` is after a move or resize, so the rect it had before a
/// maximize is known when the session is saved (#7329). Cheap and safe on the
/// event-loop thread.
pub(crate) fn track_window_geometry(window: &WebviewWindow) {
    let Some(geometry) = live_geometry(window) else {
        return;
    };
    let state = if window.is_fullscreen().unwrap_or(false) {
        Observed::Fullscreen
    } else if geometry.maximized {
        Observed::Maximized
    } else {
        Observed::Normal
    };
    NORMAL_RECTS.observe(window.label(), geometry, state, Instant::now());
}

/// Window `label` is gone: drop its tracked rect (#7329).
pub(crate) fn forget_window_geometry(label: &str) {
    NORMAL_RECTS.forget(label);
}

/// The geometry to save for `window`, or `None` when it is minimized or
/// hidden (its rect is meaningless then, e.g. far off-screen on Windows) or
/// cannot be read. A maximized window is saved with the rect it had before
/// (#7329); see [`geometry_to_save`].
pub(crate) fn read_window_geometry(window: &WebviewWindow) -> Option<WorkspaceWindowGeometry> {
    let live = live_geometry(window)?;
    Some(geometry_to_save(
        live,
        NORMAL_RECTS.last_normal(window.label(), Instant::now()),
    ))
}

/// A window labelled `label`, built like `source`, was just opened at the
/// saved `geometry`: remember the rect it was placed at as its normal rect, so
/// a window that is restored maximized and saved again keeps it (#7329).
pub(crate) fn seed_restored_geometry(
    label: &str,
    source: &WebviewWindow,
    geometry: &WorkspaceWindowGeometry,
) {
    if let Some((rect, _)) = place_saved_rect(
        saved_rect(geometry),
        live_frame(source),
        &monitor_areas(source),
    ) {
        NORMAL_RECTS.seed(label, placed_geometry(rect));
    }
}

/// A placed rect as a saved geometry (not maximized).
fn placed_geometry(rect: ScreenRect) -> WorkspaceWindowGeometry {
    WorkspaceWindowGeometry {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        maximized: false,
    }
}

/// The saved rect as a [`ScreenRect`].
fn saved_rect(geometry: &WorkspaceWindowGeometry) -> ScreenRect {
    ScreenRect {
        x: geometry.x,
        y: geometry.y,
        width: geometry.width,
        height: geometry.height,
    }
}

/// The frame (title bar, borders) of `window`: its outer size minus its inner
/// size, or the platform's standard frame when it cannot be measured (#7287).
fn live_frame(window: &WebviewWindow) -> WindowFrame {
    let outer = window.outer_size().ok().map(|s| (s.width, s.height));
    let inner = window.inner_size().ok().map(|s| (s.width, s.height));
    window_frame(
        outer,
        inner,
        window.scale_factor().unwrap_or(1.0),
        window.is_decorated().unwrap_or(true),
        ZERO_FRAME_IS_MEASURED,
        FALLBACK_FRAME,
    )
}

/// Where a window restored with `geometry` opens, clamped onto the monitors
/// `source` can see. The new window is built like `source`, so `source`'s frame
/// stands in for its own when fitting the whole window into the work area. `None` when no monitor is known or the saved size is
/// empty; the OS then places the window.
pub(crate) fn placement_for_saved(
    source: &WebviewWindow,
    geometry: &WorkspaceWindowGeometry,
) -> Option<WindowPlacement> {
    if geometry.width == 0 || geometry.height == 0 {
        return None;
    }
    let (rect, scale) = place_saved_rect(
        saved_rect(geometry),
        live_frame(source),
        &monitor_areas(source),
    )?;
    Some(WindowPlacement {
        x: f64::from(rect.x) / scale,
        y: f64::from(rect.y) / scale,
        width: f64::from(rect.width) / scale,
        height: f64::from(rect.height) / scale,
    })
}

/// Put the **calling** window back where it was saved (#7057): the main window
/// on session restore or workspace launch. The rect is clamped onto a monitor
/// that is still connected, title bar included; a window that was maximized
/// is maximized again, over the rect it had before (#7329).
/// The placement is never undone by a later un-maximize (#7801): on macOS a
/// zoomed window is not un-maximized at all, see [`restore_steps`].
/// Without a known monitor the window keeps its current place.
#[tauri::command]
pub fn restore_window_geometry(
    window: WebviewWindow,
    geometry: WorkspaceWindowGeometry,
) -> Result<(), String> {
    if geometry.width == 0 || geometry.height == 0 {
        return Ok(());
    }
    let placed = place_saved_rect(
        saved_rect(&geometry),
        live_frame(&window),
        &monitor_areas(&window),
    );
    let Some((rect, _)) = placed else {
        return Ok(());
    };
    // On macOS the un-maximize is skipped: it is a queued `zoom:` that would
    // run after the placement and undo it (#7801); see [`ZOOM_IS_A_FRAME`].
    let steps = restore_steps(
        window.is_maximized().unwrap_or(false),
        geometry.maximized,
        ZOOM_IS_A_FRAME,
    );
    for step in steps {
        match step {
            RestoreStep::Unmaximize => window.unmaximize().map_err(|e| e.to_string())?,
            RestoreStep::Place => {
                window
                    .set_size(PhysicalSize::new(rect.width, rect.height))
                    .map_err(|e| e.to_string())?;
                window
                    .set_position(PhysicalPosition::new(rect.x, rect.y))
                    .map_err(|e| e.to_string())?;
                // The rect to return to, also when the window maximizes in the
                // same breath.
                NORMAL_RECTS.seed(window.label(), placed_geometry(rect));
            }
            RestoreStep::Maximize => window.maximize().map_err(|e| e.to_string())?,
        }
    }
    Ok(())
}
