"""App-free checks of the live restart comparisons (#7069).

``termihub_harness.restart_restore`` reads tabs, colors and window geometry out
of the app's state and the saved ``last-session.json`` for
``test_restart_restore_ui.py``. These tests pin that arithmetic without an app
or display.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from termihub_harness.restart_restore import (
    MIN_LOGICAL_SIZE,
    SavedGeometry,
    TabRecord,
    clamp_problems,
    invisible_border,
    geometry_problems,
    kind_of_content,
    kinds_of,
    live_tabs,
    normalize_color,
    pick_target_geometry,
    saved_group_tabs,
    saved_tabs,
    saved_window_geometry,
    tab_problems,
    target_problems,
)
from termihub_harness.ui.restart_restore import RestartRestoreUi
from termihub_harness.window_layout import WindowGeometry


def _rect(x: int, y: int, w: int, h: int) -> dict[str, int]:
    return {"x": x, "y": y, "width": w, "height": h}


def _geometry(
    *,
    outer=(100, 80, 2560, 1656),
    inner=(100, 136, 2560, 1600),
    scale: float = 2.0,
    work_area=(0, 50, 2880, 1750),
) -> WindowGeometry:
    return WindowGeometry.from_bridge(
        {
            "label": "main",
            "scaleFactor": scale,
            "outer": _rect(*outer),
            "inner": _rect(*inner),
            "monitors": [
                {"scaleFactor": scale, "workArea": _rect(*work_area), "bounds": _rect(*work_area)}
            ],
        }
    )


LIVE_ROOT: dict[str, Any] = {
    "type": "split",
    "direction": "horizontal",
    "children": [
        {
            "type": "leaf",
            "id": "p1",
            "tabs": [
                {"id": "t1", "title": "rr-shell", "contentType": "terminal"},
                {
                    "id": "t2",
                    "title": "rr_x.txt",
                    "contentType": "editor",
                    "editorMeta": {"filePath": "/home/u/rr_x.txt", "isRemote": False},
                },
            ],
        },
        {
            "type": "leaf",
            "id": "p2",
            "tabs": [{"id": "t3", "title": "Ping", "contentType": "network-diagnostic"}],
        },
    ],
}

SAVED_DOC: dict[str, Any] = {
    "version": "1",
    "activeGroupIndex": 0,
    "tabGroups": [
        {
            "name": "Main",
            "layout": {
                "type": "split",
                "direction": "horizontal",
                "children": [
                    {
                        "type": "leaf",
                        "tabs": [
                            {"title": "rr-shell", "color": "#EF4444"},
                            {
                                "title": "rr_x.txt",
                                "kind": "editor",
                                "color": "#22c55e",
                                "editor": {"filePath": "/home/u/rr_x.txt"},
                            },
                        ],
                    },
                    {
                        "type": "leaf",
                        "tabs": [{"title": "Ping", "kind": "network-tool", "color": "#8b5cf6"}],
                    },
                ],
            },
        }
    ],
    "windows": [{"id": "main", "geometry": {"x": 230, "y": 190, "width": 1786, "height": 1280}}],
}

COLORS = {"t1": "#ef4444", "t2": "#22C55E", "t3": "#8b5cf6"}


# ── Tabs ─────────────────────────────────────────────────────────────────────
def test_kind_of_content_maps_live_content_types_to_saved_kinds():
    assert kind_of_content("terminal") == "terminal"
    assert kind_of_content("network-diagnostic") == "network-tool"
    assert kind_of_content("editor") == "editor"
    assert kind_of_content(None) == "terminal"
    assert kind_of_content("something-new") == "something-new"


def test_normalize_color_trims_and_lowercases():
    assert normalize_color(" #EF4444 ") == "#ef4444"
    assert normalize_color("") is None
    assert normalize_color(None) is None
    assert normalize_color(7) is None


def test_live_tabs_reads_each_panel_in_tree_order():
    tabs = live_tabs(LIVE_ROOT, COLORS)
    assert tabs == [
        [
            TabRecord("rr-shell", "terminal", "#ef4444"),
            TabRecord("rr_x.txt", "editor", "#22c55e", "/home/u/rr_x.txt"),
        ],
        [TabRecord("Ping", "network-tool", "#8b5cf6")],
    ]
    assert kinds_of(tabs) == {"terminal", "editor", "network-tool"}


def test_live_tabs_without_colors_leaves_them_unset():
    tabs = live_tabs(LIVE_ROOT, None)
    assert all(tab.color is None for panel in tabs for tab in panel)


def test_live_tabs_of_a_single_leaf_and_of_nothing():
    leaf = {"type": "leaf", "tabs": [{"id": "a", "title": "x", "contentType": "terminal"}]}
    assert live_tabs(leaf, {}) == [[TabRecord("x", "terminal")]]
    assert live_tabs(None, {}) == []


def test_saved_tabs_match_the_live_tabs_they_were_saved_from():
    assert saved_group_tabs(SAVED_DOC) == [live_tabs(LIVE_ROOT, COLORS)]


def test_saved_tabs_default_kind_is_terminal_and_ignore_junk():
    layout = {"type": "leaf", "tabs": [{"title": "t"}, "junk", {"kind": "editor"}]}
    assert saved_tabs(layout) == [[TabRecord("t", "terminal"), TabRecord("", "editor")]]
    assert saved_group_tabs(None) == []
    assert saved_group_tabs({"tabGroups": ["junk"]}) == []


def test_tab_problems_is_empty_for_the_same_tabs():
    tabs = live_tabs(LIVE_ROOT, COLORS)
    assert tab_problems(tabs, live_tabs(LIVE_ROOT, COLORS)) == []


def test_tab_problems_names_a_lost_color_and_a_wrong_kind():
    want = live_tabs(LIVE_ROOT, COLORS)
    got = [
        [TabRecord("rr-shell", "terminal"), want[0][1]],
        [TabRecord("Ping", "terminal", "#8b5cf6")],
    ]
    problems = tab_problems(want, got)
    assert len(problems) == 2
    assert "panel 0 tab 0" in problems[0] and "color=#ef4444" in problems[0]
    assert "panel 1 tab 0" in problems[1] and "network-tool" in problems[1]


def test_tab_problems_names_missing_panels_and_tabs():
    want = live_tabs(LIVE_ROOT, COLORS)
    assert tab_problems(want, want[:1]) == ["1 panels, want 2"]
    problems = tab_problems(want, [want[0][:1], want[1]])
    assert problems and "panel 0: 1 tabs" in problems[0]


# ── Saved geometry ───────────────────────────────────────────────────────────
def test_saved_window_geometry_reads_the_main_window():
    assert saved_window_geometry(SAVED_DOC) == SavedGeometry(230, 190, 1786, 1280)


@pytest.mark.parametrize(
    "doc",
    [
        None,
        {},
        {"windows": []},
        {"windows": [{"id": "win-2", "geometry": {"x": 1, "y": 1, "width": 1, "height": 1}}]},
        {"windows": [{"id": "main"}]},
        {"windows": [{"id": "main", "geometry": {"x": 1}}]},
    ],
)
def test_saved_window_geometry_is_none_without_a_main_geometry(doc):
    assert saved_window_geometry(doc) is None


def test_saved_geometry_keeps_maximized():
    raw = {"x": 0, "y": 0, "width": 10, "height": 10, "maximized": True}
    assert SavedGeometry.from_saved(raw).maximized is True


def test_saved_geometry_from_live_is_outer_corner_and_inner_size():
    live = _geometry()
    assert SavedGeometry.from_live(live) == SavedGeometry(100, 80, 2560, 1600)


def test_geometry_problems_is_exact_by_default():
    want = SavedGeometry(230, 190, 1786, 1280)
    assert geometry_problems(want, want, what="w") == []
    problems = geometry_problems(want, SavedGeometry(231, 190, 1786, 1279), what="w")
    assert problems == ["w: x is 231, want 230", "w: height is 1279, want 1280"]
    assert geometry_problems(want, SavedGeometry(231, 190, 1786, 1279), what="w", tol=1) == []


def test_geometry_problems_names_a_missing_geometry_and_maximized():
    want = SavedGeometry(0, 0, 10, 10)
    assert geometry_problems(want, None, what="w") == ["w: no geometry, want (0, 0) 10x10"]
    assert geometry_problems(want, SavedGeometry(0, 0, 10, 10, True), what="w") == [
        "w: maximized is True, want False"
    ]


# ── Target geometry ──────────────────────────────────────────────────────────
def test_pick_target_geometry_lies_inside_the_work_area():
    current = _geometry()
    target = pick_target_geometry(current)
    area = current.work_area()
    assert (target.x, target.y) == (230, 190)
    assert (target.width, target.height) == (893, 640)
    # The outer frame (title bar included) still fits, so the restore's clamp
    # onto the monitor leaves the rect as it is.
    frame = current.outer.height - current.inner.height
    assert target.x + target.width * current.scale <= area.right
    assert target.y + target.height * current.scale + frame <= area.bottom


def test_pick_target_geometry_never_goes_below_the_minimum_size():
    small = _geometry(
        outer=(0, 0, 800, 600), inner=(0, 28, 800, 572), scale=1.0, work_area=(0, 0, 1024, 740)
    )
    target = pick_target_geometry(small)
    assert (target.width, target.height) >= MIN_LOGICAL_SIZE


def test_pick_target_geometry_moves_and_resizes_a_window_already_there():
    first = pick_target_geometry(_geometry())
    there = _geometry(
        outer=(first.x, first.y, first.width * 2, first.height * 2 + 56),
        inner=(first.x, first.y + 56, first.width * 2, first.height * 2),
    )
    second = pick_target_geometry(there)
    assert (second.x, second.y) != (first.x, first.y)
    assert (second.width, second.height) != (first.width, first.height)
    assert (second.width, second.height) >= MIN_LOGICAL_SIZE


# The macos-latest runner: a 1024x768 screen at scale 1, a 31 px menu bar and
# the Dock below a work area 679 px high, and a 28 px title bar. The fixed 8 %
# offset put the 640 px window's bottom at 725, past the work area's 710; the
# restore's clamp moved it up to y 70 and the exact check failed (#7069).
RUNNER = {
    "outer": (0, 31, 1024, 679),
    "inner": (0, 59, 1024, 651),
    "scale": 1.0,
    "work_area": (0, 31, 1024, 679),
}


def _placed(target, frame: int, scale: float = 1.0, work_area=RUNNER["work_area"]):
    w, h = round(target.width * scale), round(target.height * scale)
    return _geometry(
        outer=(target.x, target.y, w, h + frame),
        inner=(target.x, target.y + frame, w, h),
        scale=scale,
        work_area=work_area,
    )


def test_pick_target_geometry_fits_the_small_runner_work_area():
    current = _geometry(**RUNNER)
    target = pick_target_geometry(current)
    assert (target.width, target.height) == MIN_LOGICAL_SIZE
    # Pulled up from 31 + 54 so the 668 px outer frame ends inside 710.
    assert (target.x, target.y) == (82, 41)
    placed = _placed(target, frame=28)
    area = placed.work_area()
    assert placed.outer.inside(area)
    assert clamp_problems(SavedGeometry.from_live(placed), placed) == []


@pytest.mark.parametrize(
    "work_area, scale, frame",
    [
        ((0, 31, 1024, 679), 1.0, 28),
        ((0, 25, 1280, 775), 1.0, 28),
        ((0, 25, 1440, 875), 1.0, 32),
        ((0, 50, 2880, 1750), 2.0, 56),
        ((0, 0, 1920, 1040), 1.0, 31),
        ((0, 0, 1920, 1040), 1.25, 40),
        ((-1920, 0, 1920, 1040), 1.5, 45),
        ((0, 0, 1280, 720), 1.0, 37),
    ],
)
def test_pick_target_geometry_is_left_alone_by_the_restore_clamp(work_area, scale, frame):
    x, y, w, h = work_area
    current = _geometry(
        outer=(x, y, w, h), inner=(x, y + frame, w, h - frame), scale=scale, work_area=work_area
    )
    target = pick_target_geometry(current)
    placed = _placed(target, frame=frame, scale=scale, work_area=work_area)
    assert placed.outer.inside(placed.work_area()), (target, placed.outer)
    assert clamp_problems(SavedGeometry.from_live(placed), placed) == []
    assert (target.x, target.y) != (current.outer.x, current.outer.y)


def test_pick_target_geometry_refuses_a_work_area_too_small_for_an_exact_check():
    tiny = _geometry(
        outer=(0, 25, 800, 600), inner=(0, 53, 800, 572), scale=1.0, work_area=(0, 25, 1024, 640)
    )
    with pytest.raises(AssertionError, match="cannot hold a 840x640 window"):
        pick_target_geometry(tiny)


def test_pick_target_geometry_nudges_back_inside_when_already_there():
    first = pick_target_geometry(_geometry(**RUNNER))
    there = _placed(first, frame=28)
    second = pick_target_geometry(there)
    assert (second.x, second.y) != (first.x, first.y)
    moved = _placed(second, frame=28)
    assert moved.outer.inside(moved.work_area())


def test_clamp_problems_names_the_rect_the_restore_would_move():
    # The failing nightly's placement: y 85 with a 640 px inner height.
    current = _geometry(**RUNNER)
    problems = clamp_problems(SavedGeometry(82, 85, 840, 640), current)
    # The whole outer frame, 28 px title bar included, fits (#7287).
    assert problems == [
        "the restore would clamp the window (82, 85) 840x640 to (82, 42) 840x640 "
        "(frame 0x28) inside the work area (0, 31) 1024x679"
    ]


def test_clamp_problems_counts_the_title_bar():
    # The old inner-only clamp's result: the inner bottom meets 710, but the
    # outer frame ends at 738, under the Dock (#7287).
    current = _geometry(**RUNNER)
    assert clamp_problems(SavedGeometry(82, 70, 840, 640), current) != []
    # Outer frame flush with the work area's bottom: left alone.
    assert clamp_problems(SavedGeometry(82, 42, 840, 640), current) == []


@pytest.mark.parametrize(
    "work_area, scale, frame",
    [
        ((0, 31, 1024, 679), 1.0, 28),
        ((0, 25, 1280, 775), 1.0, 28),
        ((0, 25, 1440, 875), 1.0, 32),
        ((0, 50, 2880, 1750), 2.0, 56),
        ((0, 0, 1920, 1040), 1.0, 31),
        ((0, 0, 1920, 1040), 1.25, 40),
        ((-1920, 0, 1920, 1040), 1.5, 45),
        ((0, 0, 1280, 720), 1.0, 37),
    ],
)
def test_clamp_problems_mirrors_the_rust_bottom_edge_cases(work_area, scale, frame):
    # The same shapes and cases as geometry_tests.rs (#7287).
    x, y, w, h = work_area
    current = _geometry(
        outer=(x, y, w, h), inner=(x, y + frame, w, h - frame), scale=scale, work_area=work_area
    )
    half_w, half_h = w // 2, h // 2
    bottom = y + h
    # Inner rect on the bottom edge: moved up by the title bar.
    problems = clamp_problems(SavedGeometry(x + 10, bottom - half_h, half_w, half_h), current)
    moved = f"to ({x + 10}, {bottom - half_h - frame}) {half_w}x{half_h}"
    assert problems and moved in problems[0], problems
    # Outer frame flush with the bottom-right corner, or the top-left: kept.
    corner = SavedGeometry(x + w - half_w, bottom - half_h - frame, half_w, half_h)
    assert clamp_problems(corner, current) == []
    assert clamp_problems(SavedGeometry(x, y, half_w, half_h), current) == []


def test_target_problems_accepts_the_placed_window():
    target = pick_target_geometry(_geometry())
    placed = _geometry(
        outer=(target.x, target.y, target.width * 2, target.height * 2 + 56),
        inner=(target.x, target.y + 56, target.width * 2 + 1, target.height * 2),
    )
    assert target_problems(target, placed) == []


def test_target_problems_names_a_window_that_did_not_move_or_resize():
    target = pick_target_geometry(_geometry())
    problems = target_problems(target, _geometry())
    assert any(p.startswith("the window is at (100, 80)") for p in problems)
    assert any(p.startswith("the window width is 2560") for p in problems)
    assert any(p.startswith("the window height is 1600") for p in problems)


# ── The mixin's save / quit / relaunch flow against a stub app ───────────────
class _StubDriver:
    """Answers the bridge verbs ``RestartRestoreUi`` uses, from plain state."""

    def __init__(self, geometry: dict[str, Any]) -> None:
        self.geometry = geometry
        self.state: dict[str, Any] = {"rootPanel": LIVE_ROOT, "tabColors": dict(COLORS)}
        self.exited = False

    def window_geometry(self) -> dict[str, Any]:
        return self.geometry

    def move_window(self, x: int, y: int) -> None:
        dx, dy = x - self.geometry["outer"]["x"], y - self.geometry["outer"]["y"]
        for key in ("outer", "inner"):
            self.geometry[key]["x"] += dx
            self.geometry[key]["y"] += dy

    def resize_window(self, width: float, height: float) -> None:
        scale = self.geometry["scaleFactor"]
        frame = self.geometry["outer"]["height"] - self.geometry["inner"]["height"]
        self.geometry["inner"].update(width=round(width * scale), height=round(height * scale))
        self.geometry["outer"].update(
            width=round(width * scale), height=round(height * scale) + frame
        )

    def get_state(self, key: str) -> Any:
        return self.state.get(key)

    def exit_app(self) -> None:
        self.exited = True


class _StubApp:
    def __init__(self, driver: _StubDriver) -> None:
        self.driver = driver

    def launch_env(self) -> dict[str, str]:
        return {}

    def wait_exited(self, timeout: float) -> bool:
        return self.driver.exited


def _stub_suite(tmp_path, *, restore_colors: bool = True):

    bridge = {
        "label": "main",
        "scaleFactor": 2.0,
        "outer": _rect(100, 80, 2560, 1656),
        "inner": _rect(100, 136, 2560, 1600),
        "monitors": [{"scaleFactor": 2.0, "workArea": _rect(0, 50, 2880, 1750)}],
    }

    class Suite(RestartRestoreUi):
        driver = _StubDriver(bridge)
        app = _StubApp(driver)
        config_dir = tmp_path
        settings: dict[str, Any] = {}
        selected: list[tuple[Any, ...]] = []

        def wait(self, predicate, *, timeout=0.0, interval=0.0, what="condition"):
            for _ in range(3):
                value = predicate()
                if value:
                    return value
            raise AssertionError(f"timed out waiting for {what}")

        def write_settings_file(self, **fields: Any) -> None:
            self.settings.update(fields)

        def select_setting(self, category, test_id, value, *, key, expected) -> None:
            self.selected.append((category, test_id, value, key, expected))

        def restart_app(self, between=None, *, args=()) -> None:
            between()
            # The relaunched app restores the tabs (fresh ids) and the window.
            self.driver.exited = False
            if not restore_colors:
                self.driver.state["tabColors"] = {}

        def save(self) -> None:
            doc = json.loads(json.dumps(SAVED_DOC))
            live = SavedGeometry.from_live(self.live_geometry())
            doc["windows"][0]["geometry"] = {
                "x": live.x, "y": live.y, "width": live.width, "height": live.height
            }
            (tmp_path / "last-session.json").write_text(json.dumps(doc), encoding="utf-8")

    return Suite()


def test_the_mixin_flow_passes_when_the_app_restores_everything(tmp_path):
    suite = _stub_suite(tmp_path)
    tabs = suite.tab_records()
    geometry = suite.place_window()
    assert geometry == SavedGeometry(230, 190, 1786, 1280)
    suite.save()
    suite.wait_session_saved(tabs, geometry)
    suite.quit_cleanly()
    suite.relaunch_restoring()
    assert suite.settings == {"restoreLastSessionMode": "always"}
    suite.wait_restored(tabs, geometry)


def test_the_mixin_flow_waits_for_the_window_in_the_saved_session(tmp_path):
    suite = _stub_suite(tmp_path)
    tabs = suite.tab_records()
    suite.save()  # saved before the move: the old rect
    geometry = suite.place_window()
    with pytest.raises(AssertionError, match="the saved window: x is 100, want 230"):
        suite.wait_session_saved(tabs, geometry)


def test_the_mixin_flow_names_colors_the_restart_lost(tmp_path):
    suite = _stub_suite(tmp_path, restore_colors=False)
    tabs = suite.tab_records()
    geometry = suite.place_window()
    suite.quit_cleanly()
    suite.relaunch_restoring()
    with pytest.raises(AssertionError, match="panel 0 tab 0"):
        suite.wait_restored(tabs, geometry)


def test_restore_mode_is_chosen_in_settings_so_it_is_saved(tmp_path):
    # A live-region patch never reaches settings.json (#4017), and a sidebar
    # switch's layout write then put the saved "never" back, so the app saved no
    # last session at all (#7069). The mode goes through the Settings select,
    # which waits until settings.json holds it.
    suite = _stub_suite(tmp_path)
    suite.restore_last_session_always()
    assert suite.selected == [
        (
            "sessions",
            "settings-restore-last-session-mode",
            "always",
            "restoreLastSessionMode",
            "always",
        )
    ]


def test_quit_cleanly_fails_when_the_app_does_not_exit(tmp_path):
    suite = _stub_suite(tmp_path)
    suite.driver.exit_app = lambda: None
    with pytest.raises(AssertionError, match="did not quit"):
        suite.quit_cleanly()


# ── the invisible resize border of a Windows window (#7329) ────────────────
def _windows_geometry(outer, *, scale: float = 1.0, work_area=(0, 0, 1920, 1040)) -> WindowGeometry:
    """A decorated Windows window: 8 px invisible border a side, 31 px caption."""
    border, caption = round(8 * scale), round(31 * scale)
    x, y, w, h = outer
    return _geometry(
        outer=outer,
        inner=(x + border, y + caption, w - 2 * border, h - caption - border),
        scale=scale,
        work_area=work_area,
    )


def test_invisible_border_is_half_the_side_frame_on_windows_only():
    current = _windows_geometry((-8, 0, 976, 1048))
    assert invisible_border(current, "win32") == 8
    assert invisible_border(_windows_geometry((-12, 0, 1464, 1572), scale=1.5), "win32") == 12
    # macOS and Linux windows have no invisible border, whatever their frame.
    assert invisible_border(current, "darwin") == 0
    assert invisible_border(current, "linux") == 0


@pytest.mark.parametrize("outer", [(-8, 0, 976, 1048), (952, 0, 976, 1048), (292, 500, 816, 548)])
def test_clamp_problems_keeps_a_snapped_window_on_windows(outer):
    # Snapped left, snapped right, and sitting on the taskbar: the visible
    # frame is flush with the work area, only the border is outside it.
    current = _windows_geometry(outer)
    saved = SavedGeometry.from_live(current)
    assert clamp_problems(saved, current, platform="win32") == []
    # The same rect without the allowance is moved inwards: the bug.
    assert clamp_problems(saved, current, platform="linux") != []


def test_clamp_problems_still_moves_a_window_that_is_further_out_on_windows():
    current = _windows_geometry((-30, 600, 816, 540))
    problems = clamp_problems(SavedGeometry(-30, 600, 800, 501), current, platform="win32")
    # As geometry_tests.rs: back to x -8, the visible frame flush with the edge.
    assert problems and "to (-8, 508) 800x501" in problems[0], problems


def test_clamp_problems_never_lets_the_title_bar_overhang():
    current = _windows_geometry((100, -8, 816, 540))
    problems = clamp_problems(SavedGeometry(100, -8, 800, 501), current, platform="win32")
    assert problems and "to (100, 0) 800x501" in problems[0], problems


# The nightly macOS runner of run 48721981783: outer size == inner size, so the
# measured frame is empty, and a window saved at y 67 fits the work area
# (0, 31) 1024x677 exactly (bottom 707 <= 708).
ZERO_FRAME_RUNNER = {
    "outer": (82, 40, 840, 640),
    "inner": (82, 40, 840, 640),
    "scale": 1.0,
    "work_area": (0, 31, 1024, 677),
}


@pytest.mark.parametrize("platform", ["darwin", "win32"])
def test_clamp_problems_keeps_a_measured_zero_frame(platform):
    current = _geometry(**ZERO_FRAME_RUNNER)
    assert clamp_problems(SavedGeometry(82, 67, 840, 640), current, platform) == []
    # One pixel lower and the window's bottom passes the work area's.
    assert clamp_problems(SavedGeometry(82, 69, 840, 640), current, platform) == [
        "the restore would clamp the window (82, 69) 840x640 to (82, 68) 840x640 "
        "(frame 0x0) inside the work area (0, 31) 1024x677"
    ]


def test_clamp_problems_uses_the_linux_fallback_title_bar_for_a_zero_frame():
    current = _geometry(**ZERO_FRAME_RUNNER)
    assert clamp_problems(SavedGeometry(82, 67, 840, 640), current, "linux") == [
        "the restore would clamp the window (82, 67) 840x640 to (82, 31) 840x640 "
        "(frame 0x37) inside the work area (0, 31) 1024x677"
    ]
    scaled = _geometry(**{**ZERO_FRAME_RUNNER, "scale": 1.5})
    assert "(frame 0x56)" in clamp_problems(SavedGeometry(82, 67, 840, 640), scaled, "linux")[0]


@pytest.mark.parametrize("platform", ["darwin", "win32"])
def test_pick_target_geometry_with_a_zero_frame_is_left_alone(platform):
    current = _geometry(**ZERO_FRAME_RUNNER)
    target = pick_target_geometry(current, platform)
    placed = _placed(target, frame=0, work_area=ZERO_FRAME_RUNNER["work_area"])
    assert clamp_problems(SavedGeometry.from_live(placed), placed, platform) == []
    assert (target.x, target.y) != (current.outer.x, current.outer.y)


@pytest.mark.parametrize(
    ("platform", "want"),
    [("win32", "C:/Users/runner"), ("darwin", "/scratch/home"), ("linux", "/scratch/home")],
)
def test_app_home_is_the_folder_the_browser_opens(monkeypatch, platform, want):
    # The Windows app opens USERPROFILE, not a product run's scratch HOME (#7960).
    from termihub_harness.ui import restart_restore as ui_module

    monkeypatch.setattr(ui_module.sys, "platform", platform)
    env = {"HOME": "/scratch/home", "USERPROFILE": "C:/Users/runner"}
    fake = SimpleNamespace(app=SimpleNamespace(launch_env=lambda: env))
    assert str(ui_module.RestartRestoreUi.app_home(fake)) == str(Path(want))
