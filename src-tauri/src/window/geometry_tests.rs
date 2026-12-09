//! Tests for the pure window geometry (#7059).

use super::*;

fn rect(x: i32, y: i32, width: u32, height: u32) -> ScreenRect {
    ScreenRect {
        x,
        y,
        width,
        height,
    }
}

fn pt(x: i32, y: i32) -> ScreenPoint {
    ScreenPoint { x, y }
}

fn monitor(area: ScreenRect, scale_factor: f64) -> MonitorArea {
    MonitorArea {
        work_area: area,
        scale_factor,
    }
}

#[test]
fn contains_is_inclusive_left_top_and_exclusive_right_bottom() {
    let r = rect(10, 20, 100, 50);
    assert!(r.contains(pt(10, 20)));
    assert!(r.contains(pt(109, 69)));
    assert!(!r.contains(pt(110, 30)));
    assert!(!r.contains(pt(50, 70)));
    assert!(!r.contains(pt(9, 30)));
}

#[test]
fn client_to_screen_scales_the_client_point() {
    assert_eq!(client_to_screen(pt(100, 50), 2.0, 10.0, 5.5), pt(120, 61));
    assert_eq!(
        client_to_screen(pt(-1920, 0), 1.0, -30.0, 10.0),
        pt(-1950, 10)
    );
}

#[test]
fn client_to_screen_treats_a_bad_scale_as_one() {
    assert_eq!(client_to_screen(pt(0, 0), 0.0, 10.0, 10.0), pt(10, 10));
    assert_eq!(client_to_screen(pt(0, 0), f64::NAN, 10.0, 10.0), pt(10, 10));
}

#[test]
fn window_at_point_finds_another_window_and_skips_the_source() {
    let windows = vec![
        ("main".to_string(), rect(0, 0, 800, 600)),
        ("win-1".to_string(), rect(1000, 0, 800, 600)),
    ];
    assert_eq!(
        window_at_point(&windows, pt(1200, 100), "main"),
        Some("win-1")
    );
    // The source window under the point is never a target.
    assert_eq!(window_at_point(&windows, pt(100, 100), "main"), None);
    // Empty desktop.
    assert_eq!(window_at_point(&windows, pt(900, 100), "main"), None);
}

#[test]
fn window_at_point_skips_the_source_when_windows_overlap() {
    let windows = vec![
        ("main".to_string(), rect(0, 0, 800, 600)),
        ("win-1".to_string(), rect(400, 0, 800, 600)),
    ];
    assert_eq!(
        window_at_point(&windows, pt(500, 100), "main"),
        Some("win-1")
    );
}

#[test]
fn monitor_for_point_prefers_the_containing_monitor_then_the_nearest() {
    let monitors = [
        monitor(rect(0, 0, 1920, 1080), 1.0),
        monitor(rect(1920, 0, 2560, 1440), 2.0),
    ];
    assert_eq!(
        monitor_for_point(&monitors, pt(2000, 10)).map(|m| m.scale_factor),
        Some(2.0)
    );
    // Below the first monitor, in no monitor: the nearest wins.
    assert_eq!(
        monitor_for_point(&monitors, pt(100, 1200)).map(|m| m.scale_factor),
        Some(1.0)
    );
    assert!(monitor_for_point(&[], pt(0, 0)).is_none());
}

#[test]
fn clamp_rect_into_shifts_a_rect_back_onto_the_area() {
    let area = rect(0, 25, 1920, 1055);
    assert_eq!(
        clamp_rect_into(rect(1500, 900, 1280, 800), area),
        rect(640, 280, 1280, 800)
    );
    assert_eq!(
        clamp_rect_into(rect(-200, -50, 1280, 800), area),
        rect(0, 25, 1280, 800)
    );
    // Already inside: unchanged.
    assert_eq!(
        clamp_rect_into(rect(100, 100, 1280, 800), area),
        rect(100, 100, 1280, 800)
    );
}

#[test]
fn clamp_rect_into_shrinks_a_rect_larger_than_the_area() {
    let area = rect(1920, 0, 1280, 720);
    assert_eq!(
        clamp_rect_into(rect(1800, -10, 2560, 1600), area),
        rect(1920, 0, 1280, 720)
    );
}

#[test]
fn place_at_point_puts_the_grab_offset_under_the_pointer() {
    let monitors = [monitor(rect(0, 0, 1920, 1080), 1.0)];
    let (placed, scale) = place_at_point(pt(500, 300), (800, 600), (80, 20), &monitors).unwrap();
    assert_eq!(placed, rect(420, 280, 800, 600));
    assert_eq!(scale, 1.0);
}

#[test]
fn place_at_point_clamps_onto_the_monitor_under_the_pointer() {
    let monitors = [
        monitor(rect(0, 0, 1920, 1080), 1.0),
        monitor(rect(1920, 0, 2560, 1440), 2.0),
    ];
    // Near the right edge of the second monitor: shifted left onto it.
    let (placed, scale) = place_at_point(pt(4400, 1400), (1280, 800), (80, 20), &monitors).unwrap();
    assert_eq!(placed, rect(3200, 640, 1280, 800));
    assert_eq!(scale, 2.0);
    // Just right of the first monitor's left edge: never left of the screen.
    let (placed, _) = place_at_point(pt(10, 5), (1280, 800), (80, 20), &monitors).unwrap();
    assert_eq!(placed, rect(0, 0, 1280, 800));
}

#[test]
fn place_at_point_off_every_monitor_lands_on_the_nearest() {
    let monitors = [monitor(rect(0, 0, 1920, 1080), 1.0)];
    let (placed, _) = place_at_point(pt(5000, 5000), (800, 600), (80, 20), &monitors).unwrap();
    assert_eq!(placed, rect(1120, 480, 800, 600));
}

#[test]
fn place_at_point_without_monitors_leaves_placement_to_the_os() {
    assert!(place_at_point(pt(0, 0), (800, 600), (0, 0), &[]).is_none());
}

#[test]
fn place_saved_rect_keeps_a_rect_that_is_still_on_screen() {
    let monitors = [monitor(rect(0, 0, 1920, 1080), 1.0)];
    let (placed, scale) = place_saved_rect(rect(100, 50, 800, 600), &monitors).unwrap();
    assert_eq!(placed, rect(100, 50, 800, 600));
    assert_eq!(scale, 1.0);
}

#[test]
fn place_saved_rect_follows_the_monitor_under_its_centre() {
    let monitors = [
        monitor(rect(0, 0, 1920, 1080), 1.0),
        monitor(rect(1920, 0, 2560, 1440), 2.0),
    ];
    // Mostly on the second monitor and hanging off its right edge.
    let (placed, scale) = place_saved_rect(rect(4000, 100, 1000, 700), &monitors).unwrap();
    assert_eq!(placed, rect(3480, 100, 1000, 700));
    assert_eq!(scale, 2.0);
}

#[test]
fn place_saved_rect_from_a_disconnected_monitor_lands_on_the_nearest() {
    // Saved on a monitor left of the primary that is no longer connected.
    let monitors = [monitor(rect(0, 0, 1920, 1080), 1.0)];
    let (placed, _) = place_saved_rect(rect(-2000, 200, 1200, 800), &monitors).unwrap();
    assert_eq!(placed, rect(0, 200, 1200, 800));
}

#[test]
fn place_saved_rect_shrinks_a_rect_larger_than_the_monitor() {
    let monitors = [monitor(rect(0, 25, 1440, 875), 2.0)];
    let (placed, _) = place_saved_rect(rect(0, 0, 2560, 1600), &monitors).unwrap();
    assert_eq!(placed, rect(0, 25, 1440, 875));
}

#[test]
fn place_saved_rect_without_monitors_leaves_placement_to_the_os() {
    assert!(place_saved_rect(rect(0, 0, 800, 600), &[]).is_none());
}
