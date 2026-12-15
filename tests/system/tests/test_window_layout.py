"""App-free grades of the tear-off window geometry (#7064).

``termihub_harness.window_layout`` mirrors the backend's placement rule
(``place_at_point`` in ``app/src-tauri/src/window/geometry.rs``) and picks the
release points of ``test_os_input_tearoff.py``. These cases pin the mirror to
the Rust unit tests' numbers and the point picking to layouts the CI screens
produce, without an app or a display.
"""

from __future__ import annotations

import pytest

from termihub_harness.window_layout import (
    Monitor,
    Rect,
    ScreenUnits,
    WindowGeometry,
    clamp_rect_into,
    expected_placement,
    free_point,
    grab_px,
    monitor_for_point,
    placement_problems,
    position_for_point,
    unclamped_placement,
)

#: A 1024x768 screen with a 40 px taskbar, like the hosted Windows runners.
SMALL = Monitor(Rect(0, 0, 1024, 728), 1.0)
#: A second monitor to the right, at scale 2.
RIGHT = Monitor(Rect(1024, 0, 2560, 1400), 2.0)


def test_rect_edges_are_exclusive():
    rect = Rect(10, 20, 100, 50)
    assert rect.contains((10, 20))
    assert not rect.contains((110, 20))
    assert not rect.contains((10, 70))
    assert rect.contains((112, 20), tol=3)


def test_rect_inside_and_intersect():
    area = Rect(0, 0, 100, 100)
    assert Rect(10, 10, 90, 90).inside(area)
    assert not Rect(10, 10, 91, 90).inside(area)
    assert Rect(10, 10, 91, 90).inside(area, tol=1)
    assert Rect(50, 50, 100, 100).intersect(area) == Rect(50, 50, 50, 50)
    assert Rect(100, 0, 10, 10).intersect(area) is None


def test_window_geometry_reads_the_bridge_reply():
    raw = {
        "label": "win-1",
        "scaleFactor": 2,
        "outer": {"x": 10, "y": 20, "width": 1600, "height": 1256},
        "inner": {"x": 10, "y": 76, "width": 1600, "height": 1200},
        "monitors": [
            {
                "name": "A",
                "scaleFactor": 2,
                "bounds": {"x": 0, "y": 0, "width": 2880, "height": 1800},
                "workArea": {"x": 0, "y": 50, "width": 2880, "height": 1750},
            }
        ],
    }
    geometry = WindowGeometry.from_bridge(raw)
    assert geometry.outer == Rect(10, 20, 1600, 1256)
    assert geometry.client_to_screen(100, 10) == (210, 96)
    assert geometry.work_area() == Rect(0, 50, 2880, 1750)


def test_monitor_for_point_prefers_the_containing_one_then_the_nearest():
    monitors = [SMALL, RIGHT]
    assert monitor_for_point(monitors, (1500, 300)) is RIGHT
    assert monitor_for_point(monitors, (500, 760)) is SMALL  # below the taskbar edge
    assert monitor_for_point(monitors, (-200, 100)) is SMALL
    assert monitor_for_point([], (0, 0)) is None


def test_clamp_shifts_then_shrinks_like_geometry_rs():
    area = Rect(0, 0, 1920, 1080)
    # Shifted back from the right/bottom edge, or the left/top one.
    assert clamp_rect_into(Rect(1500, 900, 800, 600), area) == Rect(1120, 480, 800, 600)
    assert clamp_rect_into(Rect(-50, -20, 800, 600), area) == Rect(0, 0, 800, 600)
    assert clamp_rect_into(Rect(10, 10, 2500, 1200), area) == Rect(0, 0, 1920, 1080)


def test_grab_scales_with_the_window():
    assert grab_px(1.0) == (80, 16)
    assert grab_px(2.0) == (160, 32)
    assert grab_px(0) == (80, 16)


def test_expected_placement_puts_the_pointer_over_the_tab_strip():
    rect = expected_placement((300, 200), (500, 400), 1.0, [SMALL])
    assert rect == Rect(220, 184, 500, 400)
    assert unclamped_placement((300, 200), (500, 400), 1.0) == rect


def test_expected_placement_clamps_onto_the_monitor_under_the_point():
    # Released near the small screen's bottom-right corner: pulled back on screen.
    rect = expected_placement((980, 700), (816, 639), 1.0, [SMALL, RIGHT])
    assert rect == Rect(208, 89, 816, 639)
    assert rect.contains((980, 700))
    # Released on the right monitor: placed with its own grab, on that monitor.
    rect = expected_placement((3500, 1300), (1632, 1278), 2.0, [SMALL, RIGHT])
    assert rect == Rect(1952, 122, 1632, 1278)


def test_expected_placement_needs_a_monitor():
    with pytest.raises(AssertionError):
        expected_placement((0, 0), (10, 10), 1.0, [])


def test_placement_problems_accepts_the_expected_rect():
    expected = expected_placement((980, 700), (816, 639), 1.0, [SMALL])
    assert placement_problems(expected, (980, 700), expected, [SMALL], tol=4) == []
    nudged = Rect(expected.x + 3, expected.y - 2, expected.width, expected.height)
    assert placement_problems(nudged, (980, 700), expected, [SMALL], tol=4) == []


def test_placement_problems_names_every_miss():
    expected = expected_placement((980, 700), (816, 639), 1.0, [SMALL])
    # The OS's own spot: a cascade offset, default size, off the release point.
    problems = placement_problems(Rect(-300, -150, 1296, 839), (980, 700), expected, [SMALL], tol=4)
    text = "\n".join(problems)
    assert "not under the release point" in text
    assert "not fully on the work area" in text
    assert "not at the expected" in text
    assert "not 816x639" in text


def test_free_point_avoids_the_windows_and_keeps_the_margin():
    area = Rect(0, 0, 1024, 728)
    main = Rect(0, 0, 816, 639)
    point = free_point(area, [main], margin=24, prefer=(1, 1))
    assert point is not None
    assert not main.grown(24).contains(point)
    assert area.grown(-24).contains(point)
    # Preferring the bottom-right corner lands next to it.
    assert point[0] > 950 and point[1] > 650


def test_free_point_is_none_when_nothing_is_free():
    area = Rect(0, 0, 1024, 728)
    assert free_point(area, [area], margin=10) is None
    assert free_point(Rect(0, 0, 30, 30), [], margin=20) is None


def test_free_point_in_a_window_outside_another():
    main = Rect(0, 0, 816, 639)
    second = Rect(600, 0, 816, 639)
    point = free_point(second, [main], margin=16)
    assert point is not None
    assert second.contains(point) and not main.contains(point)


def test_position_for_point_moves_a_viewport_point_onto_a_target():
    raw = {
        "label": "win-1",
        "scaleFactor": 1,
        "outer": {"x": 300, "y": 200, "width": 816, "height": 639},
        "inner": {"x": 308, "y": 231, "width": 800, "height": 600},
        "monitors": [],
    }
    window = WindowGeometry.from_bridge(raw)
    x, y = position_for_point(window, (350, 20), (900, 60))
    moved = WindowGeometry.from_bridge(
        {
            **raw,
            "outer": {**raw["outer"], "x": x, "y": y},
            "inner": {**raw["inner"], "x": x + 8, "y": y + 31},
        }
    )
    assert moved.client_to_screen(350, 20) == (900, 60)


@pytest.mark.parametrize("per_os", [1.0, 2.0])
def test_screen_units_round_trip_through_the_calibrated_offset(per_os):
    units = ScreenUnits.calibrated(per_os, measured_os=(412, 307), geometry_px=(800, 600))
    assert units.to_os((800, 600)) == pytest.approx((412, 307))
    assert units.to_px(units.to_os((1234, 567))) == pytest.approx((1234, 567))
    assert ScreenUnits(2.0).to_os((200, 100)) == (100, 50)
