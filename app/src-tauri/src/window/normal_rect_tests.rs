//! Tests for the pre-maximize rect tracker (#7329).

use std::time::{Duration, Instant};

use super::*;

fn geometry(x: i32, y: i32, width: u32, height: u32) -> WorkspaceWindowGeometry {
    WorkspaceWindowGeometry {
        x,
        y,
        width,
        height,
        maximized: false,
    }
}

const NORMAL: Observed = Observed::Normal;
const MAXIMIZED: Observed = Observed::Maximized;

fn later(start: Instant, ms: u64) -> Instant {
    start + Duration::from_millis(ms)
}

#[test]
fn a_maximized_window_saves_the_rect_it_had_before() {
    let rects = NormalRects::default();
    let t = Instant::now();
    let before = geometry(120, 80, 900, 600);
    rects.observe("main", before, NORMAL, t);
    // Maximized a while later: the live rect is the whole screen.
    let screen = WorkspaceWindowGeometry {
        maximized: true,
        ..geometry(-8, -8, 1936, 1048)
    };
    rects.observe("main", screen, MAXIMIZED, later(t, 5_000));
    let saved = geometry_to_save(screen, rects.last_normal("main", later(t, 5_001)));
    assert_eq!(
        saved,
        WorkspaceWindowGeometry {
            maximized: true,
            ..before
        }
    );
}

#[test]
fn a_window_that_is_not_maximized_saves_its_live_rect() {
    let live = geometry(10, 20, 800, 600);
    assert_eq!(geometry_to_save(live, Some(geometry(1, 2, 3, 4))), live);
    assert_eq!(geometry_to_save(live, None), live);
}

#[test]
fn a_maximized_window_with_no_known_earlier_rect_saves_what_it_has() {
    // Started maximized by the OS, never seen at another size.
    let screen = WorkspaceWindowGeometry {
        maximized: true,
        ..geometry(0, 0, 1920, 1040)
    };
    let rects = NormalRects::default();
    rects.observe("main", screen, MAXIMIZED, Instant::now());
    assert_eq!(rects.last_normal("main", Instant::now()), None);
    assert_eq!(geometry_to_save(screen, None), screen);
}

#[test]
fn the_frames_of_the_maximize_animation_are_not_the_earlier_rect() {
    // macOS reports the growing window as not maximized until the zoom ends.
    let rects = NormalRects::default();
    let t = Instant::now();
    let before = geometry(120, 80, 900, 600);
    rects.observe("main", before, NORMAL, t);
    let t = later(t, 10_000);
    rects.observe("main", geometry(90, 60, 1100, 700), NORMAL, later(t, 0));
    rects.observe("main", geometry(40, 40, 1500, 900), NORMAL, later(t, 80));
    rects.observe("main", geometry(0, 25, 1800, 1000), NORMAL, later(t, 160));
    rects.observe(
        "main",
        geometry(0, 25, 1920, 1055),
        MAXIMIZED,
        later(t, 240),
    );
    assert_eq!(rects.last_normal("main", later(t, 60_000)), Some(before));
}

#[test]
fn a_rect_the_window_rested_at_becomes_the_earlier_rect() {
    let rects = NormalRects::default();
    let t = Instant::now();
    rects.observe("main", geometry(0, 0, 800, 600), NORMAL, t);
    // Dragged: many moves, then it rests.
    for i in 0..10 {
        rects.observe(
            "main",
            geometry(i * 10, 0, 800, 600),
            NORMAL,
            later(t, 1_000 + i as u64 * 16),
        );
    }
    let rested = geometry(90, 0, 800, 600);
    // Maximized well after the drag ended.
    rects.observe(
        "main",
        geometry(0, 0, 1920, 1040),
        MAXIMIZED,
        later(t, 9_000),
    );
    assert_eq!(rects.last_normal("main", later(t, 9_001)), Some(rested));
}

#[test]
fn a_rect_that_rested_is_known_even_before_another_event() {
    // Moved, then saved (the debounced save) with no event in between.
    let rects = NormalRects::default();
    let t = Instant::now();
    rects.observe("main", geometry(0, 0, 800, 600), NORMAL, t);
    let moved = geometry(300, 200, 800, 600);
    rects.observe("main", moved, NORMAL, later(t, 5_000));
    // Too fresh to trust yet: the rect before it.
    assert_eq!(
        rects.last_normal("main", later(t, 5_001)),
        Some(geometry(0, 0, 800, 600))
    );
    assert_eq!(
        rects.last_normal("main", later(t, 5_000) + SETTLE),
        Some(moved)
    );
}

#[test]
fn the_first_rect_of_a_window_is_known_at_once() {
    // A new window has no earlier rect to fall back to.
    let rects = NormalRects::default();
    let t = Instant::now();
    let first = geometry(50, 50, 1000, 700);
    rects.observe("main", first, NORMAL, t);
    assert_eq!(rects.last_normal("main", t), Some(first));
}

#[test]
fn a_restored_rect_is_known_although_the_window_maximizes_at_once() {
    // The restore sizes the window and maximizes it in the same breath.
    let rects = NormalRects::default();
    let t = Instant::now();
    let restored = geometry(120, 80, 900, 600);
    rects.seed("main", restored);
    rects.observe("main", restored, NORMAL, t);
    rects.observe("main", geometry(0, 0, 1920, 1040), MAXIMIZED, later(t, 5));
    assert_eq!(rects.last_normal("main", later(t, 6)), Some(restored));
}

#[test]
fn a_fullscreen_window_does_not_overwrite_the_earlier_rect() {
    let rects = NormalRects::default();
    let t = Instant::now();
    let before = geometry(120, 80, 900, 600);
    rects.observe("main", before, NORMAL, t);
    rects.observe(
        "main",
        geometry(0, 0, 1920, 1080),
        Observed::Fullscreen,
        later(t, 3_000),
    );
    assert_eq!(rects.last_normal("main", later(t, 3_001)), Some(before));
}

#[test]
fn windows_are_tracked_apart_and_forgotten_when_closed() {
    let rects = NormalRects::default();
    let t = Instant::now();
    rects.observe("main", geometry(1, 1, 800, 600), NORMAL, t);
    rects.observe("window-2", geometry(2, 2, 700, 500), NORMAL, t);
    assert_eq!(
        rects.last_normal("window-2", t),
        Some(geometry(2, 2, 700, 500))
    );
    rects.forget("window-2");
    assert_eq!(rects.last_normal("window-2", t), None);
    assert_eq!(rects.last_normal("main", t), Some(geometry(1, 1, 800, 600)));
    assert_eq!(rects.tracked(), 1);
}

#[test]
fn an_empty_rect_is_never_the_earlier_rect() {
    let rects = NormalRects::default();
    let t = Instant::now();
    rects.observe("main", geometry(0, 0, 0, 0), NORMAL, t);
    assert_eq!(rects.last_normal("main", later(t, 10_000)), None);
}

// ── Restore order (#7801) ────────────────────────────────────────────────────
use RestoreStep::{Maximize, Place, Unmaximize};

#[test]
fn a_zoomed_macos_window_is_placed_without_unmaximizing_first() {
    // The nightly's macOS runner: the 1280x800 window is constrained to the
    // 1024x679 work area, so it reads as zoomed at launch. The queued un-zoom
    // ran after the placement and zoomed the window back to the work area.
    assert_eq!(restore_steps(true, false, true), vec![Place]);
}

#[test]
fn a_zoomed_macos_window_saved_maximized_is_placed_then_maximized() {
    assert_eq!(restore_steps(true, true, true), vec![Place, Maximize]);
}

#[test]
fn a_maximized_window_elsewhere_is_unmaximized_before_it_is_placed() {
    assert_eq!(restore_steps(true, false, false), vec![Unmaximize, Place]);
    assert_eq!(
        restore_steps(true, true, false),
        vec![Unmaximize, Place, Maximize]
    );
}

#[test]
fn a_normal_window_is_only_placed_and_maximized_when_saved_so() {
    for zoom_is_a_frame in [true, false] {
        assert_eq!(restore_steps(false, false, zoom_is_a_frame), vec![Place]);
        assert_eq!(
            restore_steps(false, true, zoom_is_a_frame),
            vec![Place, Maximize]
        );
    }
}

#[test]
fn no_unmaximize_ever_follows_the_placement() {
    for is_maximized in [true, false] {
        for restore_maximized in [true, false] {
            for zoom_is_a_frame in [true, false] {
                let steps = restore_steps(is_maximized, restore_maximized, zoom_is_a_frame);
                let place = steps.iter().position(|s| *s == Place);
                let unmaximize = steps.iter().position(|s| *s == Unmaximize);
                assert!(place.is_some(), "{steps:?} never places the window");
                if let (Some(p), Some(u)) = (place, unmaximize) {
                    assert!(u < p, "{steps:?} un-maximizes after placing");
                }
            }
        }
    }
}

#[test]
fn only_macos_treats_the_zoom_as_a_frame() {
    assert_eq!(ZOOM_IS_A_FRAME, cfg!(target_os = "macos"));
}
