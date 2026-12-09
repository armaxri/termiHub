//! Tab tear-off placement commands (#7059).
//!
//! Where a tab dragged out of a window goes: into the termiHub window under the
//! release point, or into a window opened (or moved) under that point and
//! clamped onto a visible monitor. The rules live in the pure
//! [`crate::window::geometry`]; this module reads the live window and monitor
//! rects and applies them.

use serde::Deserialize;
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

use crate::window::geometry::{
    client_to_screen, place_at_point, window_at_point, MonitorArea, ScreenPoint, ScreenRect,
};

/// A point in the calling window's viewport, in CSS (logical) pixels — where a
/// dragged tab was released (#7059).
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct ClientPoint {
    pub x: f64,
    pub y: f64,
}

/// Where to put a new window, in logical pixels: the outer top-left corner and
/// the inner (content) size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct WindowPlacement {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// How far in from a torn-off window's top-left corner the pointer sits, in
/// logical pixels: over the first tab of its tab strip (#7059).
const TEAR_OFF_GRAB: (f64, f64) = (80.0, 16.0);

/// The calling window's drop point in physical screen coordinates.
fn drop_screen_point(window: &WebviewWindow, point: ClientPoint) -> tauri::Result<ScreenPoint> {
    let origin = window.inner_position()?;
    let scale = window.scale_factor()?;
    Ok(client_to_screen(
        ScreenPoint {
            x: origin.x,
            y: origin.y,
        },
        scale,
        point.x,
        point.y,
    ))
}

/// Every monitor's work area, for clamping a placed window onto one.
pub(crate) fn monitor_areas(window: &WebviewWindow) -> Vec<MonitorArea> {
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let area = m.work_area();
            MonitorArea {
                work_area: ScreenRect {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width,
                    height: area.size.height,
                },
                scale_factor: m.scale_factor(),
            }
        })
        .collect()
}

/// The outer rect of a window, or `None` when it is hidden, minimized or its
/// geometry cannot be read.
fn visible_window_rect(window: &WebviewWindow) -> Option<ScreenRect> {
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return None;
    }
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(ScreenRect {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

/// Where a window torn off `source` at `point` goes: under the pointer, sized
/// like `source`, clamped onto the monitor under the point (#7059). `None`
/// when the geometry cannot be read; the OS then places the window.
pub(crate) fn placement_for_drop(
    source: &WebviewWindow,
    point: ClientPoint,
) -> Option<WindowPlacement> {
    let screen = drop_screen_point(source, point).ok()?;
    let scale = source.scale_factor().ok()?;
    let outer = source.outer_size().ok()?;
    let inner = source.inner_size().ok()?;
    let grab = scaled_grab(scale);
    let (rect, monitor_scale) = place_at_point(
        screen,
        (outer.width, outer.height),
        grab,
        &monitor_areas(source),
    )?;
    // The builder takes logical units and an inner size: drop the window
    // chrome (title bar, borders) from the clamped outer rect.
    let chrome_w = outer.width.saturating_sub(inner.width);
    let chrome_h = outer.height.saturating_sub(inner.height);
    Some(WindowPlacement {
        x: f64::from(rect.x) / monitor_scale,
        y: f64::from(rect.y) / monitor_scale,
        width: f64::from(rect.width.saturating_sub(chrome_w)) / monitor_scale,
        height: f64::from(rect.height.saturating_sub(chrome_h)) / monitor_scale,
    })
}

/// [`TEAR_OFF_GRAB`] in physical pixels at `scale`.
fn scaled_grab(scale: f64) -> (i32, i32) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    (
        (TEAR_OFF_GRAB.0 * scale).round() as i32,
        (TEAR_OFF_GRAB.1 * scale).round() as i32,
    )
}

/// The label of the other termiHub window under the point where a tab was
/// released in the **calling** window (#7059), or `None` for empty desktop.
///
/// The tear-off hands the tab to that window instead of opening a new one.
/// Hidden and minimized windows are skipped. Tauri exposes no z-order, so of
/// two overlapping windows under the point the first listed wins.
#[tauri::command]
pub fn window_at_drop_point(
    app: AppHandle,
    window: WebviewWindow,
    x: f64,
    y: f64,
) -> Result<Option<String>, String> {
    let point = drop_screen_point(&window, ClientPoint { x, y }).map_err(|e| e.to_string())?;
    let rects: Vec<(String, ScreenRect)> = app
        .webview_windows()
        .into_iter()
        .filter_map(|(label, w)| visible_window_rect(&w).map(|rect| (label, rect)))
        .collect();
    Ok(window_at_point(&rects, point, window.label()).map(str::to_string))
}

/// Move the **calling** window so the point where a tab was released sits over
/// its tab strip, clamped onto the monitor under the point (#7059).
///
/// Tearing off the only tab of a secondary window moves that window instead of
/// opening another one.
#[tauri::command]
pub fn move_window_to_drop_point(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    let screen = drop_screen_point(&window, ClientPoint { x, y }).map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let Some((rect, _)) = place_at_point(
        screen,
        (size.width, size.height),
        scaled_grab(scale),
        &monitor_areas(&window),
    ) else {
        return Ok(());
    };
    window
        .set_position(PhysicalPosition::new(rect.x, rect.y))
        .map_err(|e| e.to_string())
}
