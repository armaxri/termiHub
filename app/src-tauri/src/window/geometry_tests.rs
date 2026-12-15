//! Tests for the pure window geometry (#7059).

use super::*;

const fn rect(x: i32, y: i32, width: u32, height: u32) -> ScreenRect {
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
    let (placed, scale) =
        place_saved_rect(rect(100, 50, 800, 600), WindowFrame::NONE, &monitors).unwrap();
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
    let (placed, scale) =
        place_saved_rect(rect(4000, 100, 1000, 700), WindowFrame::NONE, &monitors).unwrap();
    assert_eq!(placed, rect(3480, 100, 1000, 700));
    assert_eq!(scale, 2.0);
}

#[test]
fn place_saved_rect_from_a_disconnected_monitor_lands_on_the_nearest() {
    // Saved on a monitor left of the primary that is no longer connected.
    let monitors = [monitor(rect(0, 0, 1920, 1080), 1.0)];
    let (placed, _) =
        place_saved_rect(rect(-2000, 200, 1200, 800), WindowFrame::NONE, &monitors).unwrap();
    assert_eq!(placed, rect(0, 200, 1200, 800));
}

#[test]
fn place_saved_rect_shrinks_a_rect_larger_than_the_monitor() {
    let monitors = [monitor(rect(0, 25, 1440, 875), 2.0)];
    let (placed, _) =
        place_saved_rect(rect(0, 0, 2560, 1600), WindowFrame::NONE, &monitors).unwrap();
    assert_eq!(placed, rect(0, 25, 1440, 875));
}

#[test]
fn place_saved_rect_without_monitors_leaves_placement_to_the_os() {
    assert!(place_saved_rect(rect(0, 0, 800, 600), WindowFrame::NONE, &[]).is_none());
}

// ── The whole outer frame fits the work area (#7287) ─────────────────────────

fn frame(width: u32, height: u32, scale: f64) -> WindowFrame {
    WindowFrame {
        width,
        height,
        border: 0,
        scale,
    }
}

/// A Windows frame at `scale`: the caption, and the invisible resize border
/// the outer rect counts on the left, right and bottom (8 px at 100 %).
fn windows_frame(scale: f64) -> WindowFrame {
    let px = |v: f64| (v * scale).round() as u32;
    WindowFrame {
        width: px(16.0),
        height: px(39.0),
        border: px(8.0),
        scale,
    }
}

/// The display shapes of `clamp_problems`' tests in
/// `tests/system/tests/test_restart_restore.py`: work area, scale, title bar
/// height (physical).
const SHAPES: [(ScreenRect, f64, u32); 8] = [
    // The macos-latest runner: 1024x768, menu bar and Dock.
    (rect(0, 31, 1024, 679), 1.0, 28),
    (rect(0, 25, 1280, 775), 1.0, 28),
    (rect(0, 25, 1440, 875), 1.0, 32),
    // A Retina MacBook.
    (rect(0, 50, 2880, 1750), 2.0, 56),
    // Windows and Linux at 100 %, 125 %, 150 % (a monitor left of the primary).
    (rect(0, 0, 1920, 1040), 1.0, 31),
    (rect(0, 0, 1920, 1040), 1.25, 40),
    (rect(-1920, 0, 1920, 1040), 1.5, 45),
    (rect(0, 0, 1280, 720), 1.0, 37),
];

#[test]
fn place_saved_rect_keeps_the_title_bar_above_the_dock_on_the_small_runner() {
    // The issue's case: saved at y 85 with a 640 px inner height. The old clamp
    // fitted only the inner size (y 70, outer bottom 738 under the 710 edge).
    let monitors = [monitor(rect(0, 31, 1024, 679), 1.0)];
    let title = frame(0, 28, 1.0);
    for saved_y in [85, 70] {
        let (placed, _) = place_saved_rect(rect(82, saved_y, 840, 640), title, &monitors).unwrap();
        assert_eq!(placed, rect(82, 42, 840, 640));
        // Outer bottom 42 + 28 + 640 = 710: on the work area's edge.
    }
}

#[test]
fn place_saved_rect_pulls_a_window_at_the_bottom_edge_up_by_its_frame() {
    for (area, scale, title) in SHAPES {
        let monitors = [monitor(area, scale)];
        let f = frame(0, title, scale);
        let (w, h) = (area.width / 2, area.height / 2);
        // The inner rect ends on the work area's bottom edge: the title bar
        // above it pushes the outer frame `title` px past it.
        let y = (area.bottom() - i64::from(h)) as i32;
        let (placed, s) = place_saved_rect(rect(area.x + 10, y, w, h), f, &monitors).unwrap();
        assert_eq!(
            placed,
            rect(area.x + 10, y - title as i32, w, h),
            "{area:?}"
        );
        assert_eq!(s, scale);
        assert_eq!(
            i64::from(placed.y) + i64::from(title) + i64::from(placed.height),
            area.bottom()
        );
    }
}

#[test]
fn place_saved_rect_never_moves_a_window_whose_frame_already_fits() {
    for (area, scale, title) in SHAPES {
        let monitors = [monitor(area, scale)];
        let f = frame(0, title, scale);
        let (w, h) = (area.width / 2, area.height / 2);
        // Outer frame flush with the bottom-right corner, and with the top-left.
        let corner = rect(
            (area.right() - i64::from(w)) as i32,
            (area.bottom() - i64::from(h + title)) as i32,
            w,
            h,
        );
        for saved in [corner, rect(area.x, area.y, w, h)] {
            let (placed, _) = place_saved_rect(saved, f, &monitors).unwrap();
            assert_eq!(placed, saved, "{area:?}");
        }
    }
}

#[test]
fn place_saved_rect_is_idempotent_so_restore_never_creeps() {
    for (area, scale, title) in SHAPES {
        let monitors = [monitor(area, scale)];
        let f = frame(16, title, scale);
        for saved in [
            rect(area.x - 300, area.y - 300, area.width / 3, area.height / 3),
            rect(area.x + 50, area.y + area.height as i32 - 20, 900, 700),
            rect(area.x, area.y, area.width + 500, area.height + 500),
        ] {
            let (once, _) = place_saved_rect(saved, f, &monitors).unwrap();
            let (twice, _) = place_saved_rect(once, f, &monitors).unwrap();
            assert_eq!(once, twice, "{area:?} {saved:?}");
        }
    }
}

#[test]
fn place_saved_rect_shrinks_the_inner_size_so_the_frame_fits() {
    let monitors = [monitor(rect(0, 25, 1440, 875), 2.0)];
    let (placed, _) =
        place_saved_rect(rect(0, 0, 2560, 1600), frame(0, 56, 2.0), &monitors).unwrap();
    // The outer frame fills the work area; the content is a title bar shorter.
    assert_eq!(placed, rect(0, 25, 1440, 875 - 56));
}

#[test]
fn place_saved_rect_sizes_the_frame_for_the_target_monitor() {
    // Measured on a 100 % monitor, restored onto a 200 % one: twice the frame.
    let monitors = [
        monitor(rect(0, 0, 1920, 1040), 1.0),
        monitor(rect(1920, 0, 2880, 1750), 2.0),
    ];
    let (placed, scale) =
        place_saved_rect(rect(2000, 1000, 1200, 750), frame(0, 28, 1.0), &monitors).unwrap();
    assert_eq!(scale, 2.0);
    assert_eq!(placed, rect(2000, 1750 - 750 - 56, 1200, 750));
}

#[test]
fn window_frame_is_the_outer_size_minus_the_inner_size() {
    for zero_is_measured in [true, false] {
        let f = window_frame(
            Some((1936, 1079)),
            Some((1920, 1040)),
            1.0,
            true,
            zero_is_measured,
            FALLBACK_FRAME,
        );
        // Windows counts its invisible resize border into the outer size:
        // half the extra width (8 px) is that border. Elsewhere there is none.
        #[cfg(target_os = "windows")]
        let expected = windows_frame(1.0);
        #[cfg(not(target_os = "windows"))]
        let expected = frame(16, 39, 1.0);
        assert_eq!(f, expected);
        assert_eq!(f.at_scale(1.0), (16, 39));
        assert_eq!(f.at_scale(2.0), (32, 78));
    }
}

#[test]
fn window_frame_of_an_undecorated_window_is_empty() {
    for zero_is_measured in [true, false] {
        let f = window_frame(
            Some((800, 600)),
            Some((800, 600)),
            2.0,
            false,
            zero_is_measured,
            FALLBACK_FRAME,
        );
        assert_eq!(f.at_scale(2.0), (0, 0));
    }
}

#[test]
fn window_frame_falls_back_when_the_sizes_cannot_be_read() {
    let fallback = frame(0, 28, 1.0);
    for zero_is_measured in [true, false] {
        assert_eq!(
            window_frame(
                None,
                Some((800, 600)),
                2.0,
                true,
                zero_is_measured,
                fallback
            ),
            frame(0, 56, 2.0)
        );
        assert_eq!(
            window_frame(
                Some((800, 600)),
                None,
                1.0,
                true,
                zero_is_measured,
                fallback
            ),
            frame(0, 28, 1.0)
        );
    }
}

#[test]
fn window_frame_falls_back_for_an_unknown_zero_frame() {
    // Linux: a decorated window that reports no title bar (server-side
    // decorations GTK cannot see, or not mapped yet).
    let fallback = frame(0, 37, 1.0);
    assert_eq!(
        window_frame(
            Some((800, 600)),
            Some((800, 600)),
            1.5,
            true,
            false,
            fallback
        ),
        frame(0, 56, 1.5)
    );
}

// ── The invisible resize border may overhang the work area (#7329) ───────────

/// A 1920x1080 Windows monitor with a 40 px taskbar at the bottom.
const WINDOWS_AREA: ScreenRect = rect(0, 0, 1920, 1040);

/// The saved rect of a window whose **visible** frame is `visible`: the outer
/// rect is 8 px wider on each side and 8 px taller at the bottom.
fn saved_for_visible(visible: ScreenRect) -> ScreenRect {
    // outer = visible grown by the border; saved = outer corner + inner size,
    // and the inner size is the outer size minus the 16x39 frame.
    rect(
        visible.x - 8,
        visible.y,
        visible.width + 16 - 16,
        visible.height + 8 - 39,
    )
}

#[test]
fn place_saved_rect_keeps_a_window_snapped_to_a_screen_half_on_windows() {
    let monitors = [monitor(WINDOWS_AREA, 1.0)];
    let f = windows_frame(1.0);
    // Snapped left and snapped right: the visible frame fills its half exactly,
    // so the outer rect sticks out 8 px at the side and at the bottom.
    for visible in [rect(0, 0, 960, 1040), rect(960, 0, 960, 1040)] {
        let saved = saved_for_visible(visible);
        let (placed, _) = place_saved_rect(saved, f, &monitors).unwrap();
        assert_eq!(placed, saved, "the snapped window {visible:?} moved");
    }
}

#[test]
fn place_saved_rect_keeps_a_window_that_sits_on_the_taskbar() {
    let monitors = [monitor(WINDOWS_AREA, 1.0)];
    let saved = saved_for_visible(rect(300, 500, 800, 540));
    let (placed, _) = place_saved_rect(saved, windows_frame(1.0), &monitors).unwrap();
    assert_eq!(placed, saved);
}

#[test]
fn place_saved_rect_lets_only_the_invisible_border_overhang() {
    let monitors = [monitor(WINDOWS_AREA, 1.0)];
    let f = windows_frame(1.0);
    // 30 px past the left edge and past the bottom: back to where the visible
    // frame is flush with the work area, the border alone outside it.
    let (placed, _) = place_saved_rect(rect(-30, 600, 800, 501), f, &monitors).unwrap();
    assert_eq!(placed, rect(-8, 1040 + 8 - 540, 800, 501));
    // Past the right edge.
    let (placed, _) = place_saved_rect(rect(1500, 100, 800, 500), f, &monitors).unwrap();
    assert_eq!(placed.x, 1920 + 8 - 816);
    // The top has no invisible border: the title bar never leaves the area.
    let (placed, _) = place_saved_rect(rect(100, -8, 800, 500), f, &monitors).unwrap();
    assert_eq!(placed.y, 0);
}

#[test]
fn place_saved_rect_scales_the_border_for_the_target_monitor() {
    // Measured at 100 % (8 px), restored on a 150 % monitor: 12 px.
    let monitors = [monitor(rect(0, 0, 2880, 1560), 1.5)];
    let (placed, scale) =
        place_saved_rect(rect(-40, 0, 900, 700), windows_frame(1.0), &monitors).unwrap();
    assert_eq!(scale, 1.5);
    assert_eq!(placed.x, -12);
}

#[test]
fn place_saved_rect_fits_a_maximized_size_window_with_its_border() {
    // Larger than the screen: the visible frame ends up filling the work area.
    let monitors = [monitor(WINDOWS_AREA, 1.0)];
    let (placed, _) =
        place_saved_rect(rect(-500, -500, 4000, 3000), windows_frame(1.0), &monitors).unwrap();
    assert_eq!(placed, rect(-8, 0, 1920, 1040 + 8 - 39));
}

#[test]
fn place_saved_rect_without_a_border_keeps_the_whole_frame_inside() {
    // macOS and Linux: nothing may overhang, as before.
    let monitors = [monitor(WINDOWS_AREA, 1.0)];
    let (placed, _) =
        place_saved_rect(rect(-8, 0, 960, 1009), frame(16, 39, 1.0), &monitors).unwrap();
    assert_eq!(placed, rect(0, 0, 960, 1001));
}

#[test]
fn place_saved_rect_with_a_border_is_idempotent() {
    for scale in [1.0, 1.25, 1.5] {
        let monitors = [monitor(rect(0, 0, 1920, 1040), scale)];
        let f = windows_frame(scale);
        for saved in [
            rect(-300, -300, 700, 500),
            rect(1500, 900, 900, 700),
            rect(0, 0, 2500, 1500),
            rect(-8, 0, 960, 1009),
        ] {
            let (once, _) = place_saved_rect(saved, f, &monitors).unwrap();
            let (twice, _) = place_saved_rect(once, f, &monitors).unwrap();
            assert_eq!(once, twice, "{scale} {saved:?}");
        }
    }
}

#[test]
fn window_frame_measures_the_invisible_border_where_the_platform_has_one() {
    let windows = WindowFrame {
        width: 16,
        height: 39,
        border: 8,
        scale: 1.0,
    };
    // 150 %: outer 24 px wider than inner, 12 px a side.
    let f = window_frame(
        Some((1464, 958)),
        Some((1440, 900)),
        1.5,
        true,
        false,
        windows,
    );
    assert_eq!((f.width, f.height, f.border), (24, 58, 12));
    assert_eq!(f.border_at_scale(1.0), 8);
    // Sizes unreadable: the fallback's border, sized for the scale.
    let f = window_frame(None, None, 2.0, true, false, windows);
    assert_eq!((f.width, f.height, f.border), (32, 78, 16));
    // A platform without one never gets a border, whatever the sizes say.
    let f = window_frame(
        Some((1936, 1079)),
        Some((1920, 1040)),
        1.0,
        true,
        false,
        frame(0, 28, 1.0),
    );
    assert_eq!(f.border, 0);
    // An undecorated window has no border either.
    let f = window_frame(
        Some((800, 600)),
        Some((800, 600)),
        1.0,
        false,
        false,
        windows,
    );
    assert_eq!(f.border, 0);
}

#[cfg(target_os = "windows")]
#[test]
fn the_windows_fallback_frame_has_the_resize_border() {
    assert_eq!(FALLBACK_FRAME.border, 8);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn the_fallback_frame_has_no_invisible_border_off_windows() {
    assert_eq!(FALLBACK_FRAME.border, 0);
}

#[test]
fn window_frame_keeps_a_measured_zero_frame() {
    // macOS/Windows: outer == inner is a measurement, not a missing value. The
    // nightly macOS runner reports it; the 28 pt fallback then moved a window
    // that fit from y 67 to y 40.
    let fallback = frame(0, 28, 1.0);
    assert_eq!(
        window_frame(
            Some((840, 640)),
            Some((840, 640)),
            1.0,
            true,
            true,
            fallback
        ),
        frame(0, 0, 1.0)
    );
}

#[test]
fn zero_frame_is_measured_on_macos_and_windows_only() {
    assert_eq!(
        ZERO_FRAME_IS_MEASURED,
        cfg!(any(target_os = "macos", target_os = "windows"))
    );
}

#[test]
fn a_window_that_fits_with_a_measured_zero_frame_is_not_moved() {
    // The failing nightly (run 48721981783): the macOS runner's work area
    // (0, 31) 1024x677, a window saved at (82, 67) 840x640 whose outer size
    // equals its inner size. It fits (bottom 707 <= 708) and must stay put.
    let monitors = [monitor(rect(0, 31, 1024, 677), 1.0)];
    let saved = rect(82, 67, 840, 640);
    let measured = window_frame(
        Some((840, 640)),
        Some((840, 640)),
        1.0,
        true,
        true,
        frame(0, 28, 1.0),
    );
    let (placed, _) = place_saved_rect(saved, measured, &monitors).unwrap();
    assert_eq!(placed, saved);
    // The old fallback frame is what moved it to y 40.
    let (moved, _) = place_saved_rect(saved, frame(0, 28, 1.0), &monitors).unwrap();
    assert_eq!(moved, rect(82, 40, 840, 640));
}
