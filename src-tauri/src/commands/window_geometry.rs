//! Window geometry persistence (#7057).
//!
//! The last session and saved workspaces record where each window was and how
//! big it was. Saving reads the live geometry when the layouts are collected
//! ([`read_window_geometry`]); restoring places a spawned window through
//! [`placement_for_saved`] and moves the calling (main) window through
//! [`restore_window_geometry`]. Either way the saved rect is clamped onto a
//! monitor that is still connected by the pure
//! [`crate::window::geometry::place_saved_rect`], with the whole outer frame
//! (title bar included) inside the work area (#7287).

use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::commands::window_drop::{monitor_areas, WindowPlacement};
use crate::window::geometry::{
    place_saved_rect, window_frame, ScreenRect, WindowFrame, FALLBACK_FRAME, ZERO_FRAME_IS_MEASURED,
};
use crate::workspace::config::WorkspaceWindowGeometry;

/// The live geometry of `window`, or `None` when it is minimized or hidden
/// (its rect is meaningless then, e.g. far off-screen on Windows) or cannot be
/// read.
pub(crate) fn read_window_geometry(window: &WebviewWindow) -> Option<WorkspaceWindowGeometry> {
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
/// is maximized again.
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
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())?;
    }
    window
        .set_size(PhysicalSize::new(rect.width, rect.height))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(rect.x, rect.y))
        .map_err(|e| e.to_string())?;
    if geometry.maximized {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(())
}
