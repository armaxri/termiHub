"""Unit tests for the Retina Finder-drop product-run helpers (#5093).

``test_product_run_finder_drop.py`` only runs by hand on a Mac with a Retina
display, so what it decides from process paths, Accessibility nodes and
geometry is tested here, on every PR (no app, no Finder).
"""

from __future__ import annotations

import pytest

from termihub_harness.os_input import (
    ForeignAppAlive,
    GlobalInjectionRefused,
    HostUnavailable,
    InjectionNotAllowed,
    OsInputUnavailable,
)
from termihub_harness.os_input.macos import lsappinfo_pid
from termihub_harness.product_run.finder_drop import (
    AxNode,
    activation_point,
    press_point,
    accessibility_reason,
    app_bundle_of,
    app_width_for,
    cleanup_action,
    describe_miss,
    display_containing,
    environment_reason,
    frame_center,
    item_containers,
    name_matches,
    pick_item,
    quote_path,
    responsible_app,
    retina_monitor,
    shows_as_row,
    slot_beside,
)
from termihub_harness.window_layout import Monitor, Rect

WINDOW = (100.0, 100.0, 500.0, 400.0)


def test_retina_monitor_picks_a_scale_2_display():
    low = Monitor(Rect(0, 0, 1920, 1080), 1.0)
    small = Monitor(Rect(1920, 0, 2000, 1200), 2.0)
    big = Monitor(Rect(3920, 0, 3456, 2234), 2.0)
    assert retina_monitor([low, small, big]) == big
    assert retina_monitor([low]) is None
    assert retina_monitor([Monitor(Rect(0, 0, 10, 10), 1.5)]) is None


def test_app_bundle_of_takes_the_outermost_bundle():
    helper = "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper"
    assert app_bundle_of(helper) == "/Applications/Visual Studio Code.app"
    assert app_bundle_of("/bin/zsh") is None
    assert app_bundle_of("/Applications/iTerm.app") == "/Applications/iTerm.app"


def test_responsible_app_is_the_nearest_app_ancestor_not_the_interpreter():
    chain = [
        "/opt/homebrew/Cellar/python@3.14/3.14.4_1/Frameworks/Python.framework/Versions/3.14/"
        "Resources/Python.app/Contents/MacOS/Python",
        "/Users/x/.local/bin/uv",
        "/bin/zsh",
        "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
        "/sbin/launchd",
    ]
    assert responsible_app(chain) == "/System/Applications/Utilities/Terminal.app"
    assert responsible_app(["/usr/bin/python3", "/bin/bash", "/sbin/launchd"]) is None
    assert responsible_app([]) is None


def test_accessibility_reason_names_the_app_to_allow():
    reason = accessibility_reason("/Applications/iTerm.app", "/usr/bin/python3")
    assert reason.startswith("not tested: needs Accessibility permission for iTerm")
    assert "/Applications/iTerm.app" in reason
    assert "Privacy & Security > Accessibility" in reason
    fallback = accessibility_reason(None, "/usr/bin/python3")
    assert "the Python running the harness (/usr/bin/python3)" in fallback


def test_name_matches_with_or_without_the_extension():
    assert name_matches(["drop.txt"], "drop.txt")
    assert name_matches(["drop"], "drop.txt")
    assert name_matches([" retina finder drop "], "retina finder drop")
    assert not name_matches(["other"], "drop.txt")
    assert not name_matches([""], "drop.txt")


def test_pick_item_prefers_an_item_in_a_file_container():
    title = AxNode("AXStaticText", ("drop",), (150.0, 105.0, 60.0, 16.0), ("AXWindow",))
    label = AxNode(
        "AXStaticText", ("drop",), (300.0, 300.0, 40.0, 28.0), ("AXWindow", "AXSplitGroup", "AXList")
    )
    icon = AxNode(
        "AXImage", ("drop",), (300.0, 240.0, 64.0, 64.0), ("AXWindow", "AXSplitGroup", "AXList")
    )
    assert pick_item([title, label], "drop", WINDOW) == label
    assert pick_item([title, label, icon], "drop", WINDOW) == icon
    # Outside any item container only the window title names it: still a match.
    assert pick_item([title], "drop", WINDOW) == title


def test_pick_item_ignores_elements_outside_the_window_or_unnamed():
    outside = AxNode("AXImage", ("drop",), (900.0, 900.0, 64.0, 64.0), ("AXList",))
    no_frame = AxNode("AXImage", ("drop",), None, ("AXList",))
    empty = AxNode("AXImage", ("drop",), (300.0, 300.0, 0.0, 0.0), ("AXList",))
    other = AxNode("AXImage", ("else",), (300.0, 300.0, 64.0, 64.0), ("AXList",))
    assert pick_item([outside, no_frame, empty, other], "drop", WINDOW) is None


def test_list_view_row_text_field_beats_its_cell():
    path = ("AXWindow", "AXSplitGroup", "AXScrollArea", "AXOutline", "AXRow")
    cell = AxNode("AXCell", ("drop",), (110.0, 200.0, 300.0, 20.0), path)
    field = AxNode("AXTextField", ("drop",), (130.0, 202.0, 100.0, 16.0), (*path, "AXCell"))
    assert pick_item([cell, field], "drop", WINDOW) == field


def test_frame_center_and_display_containing():
    assert frame_center((10.0, 20.0, 100.0, 40.0)) == (60.0, 40.0)
    builtin = (0.0, 0.0, 1728.0, 1117.0)
    left = (-1920.0, 0.0, 1920.0, 1080.0)
    assert display_containing([builtin, left], (100.0, 100.0)) == builtin
    assert display_containing([builtin, left], (-5.0, 10.0)) == left
    assert display_containing([builtin], (5000.0, 10.0)) is None


def test_slot_beside_prefers_the_right_then_falls_back():
    display = (0.0, 0.0, 1728.0, 1117.0)
    assert slot_beside(display, (80.0, 80.0, 900.0, 620.0), (520, 320)) == (1000, 80)
    # No room to the right: below.
    assert slot_beside(display, (600.0, 80.0, 1100.0, 600.0), (520, 320)) == (600, 700)


def test_slot_beside_works_on_a_display_left_of_the_main_one():
    display = (-1920.0, 0.0, 1920.0, 1080.0)
    assert slot_beside(display, (-1840.0, 80.0, 900.0, 620.0), (520, 320)) == (-920, 80)


def test_slot_beside_raises_when_nothing_fits():
    with pytest.raises(ValueError, match="no 520x320 space"):
        slot_beside((0.0, 0.0, 800.0, 600.0), (0.0, 0.0, 800.0, 600.0), (520, 320))


def test_app_width_leaves_room_for_finder():
    assert app_width_for((0.0, 0.0, 1728.0, 1117.0), 520) == 900
    assert app_width_for((0.0, 0.0, 1280.0, 800.0), 520) == 700


def test_cleanup_never_closes_a_window_the_user_had_open():
    assert cleanup_action(True, "thub-finder-1", "thub-finder-1") == "close-window"
    assert cleanup_action(False, "thub-finder-1", "thub-finder-1") == "close-tab"
    assert cleanup_action(False, "Documents", "thub-finder-1") == "none"
    assert cleanup_action(False, None, "thub-finder-1") == "none"


def test_quote_path_matches_the_app():
    assert quote_path("/tmp/retina finder drop") == "'/tmp/retina finder drop'"
    assert quote_path("/tmp/it's") == "'/tmp/it'\\''s'"


def test_lsappinfo_pid_reads_both_formats():
    # macOS up to 26.
    assert lsappinfo_pid('"pid"=727\n') == 727
    # macOS 27 (the format that made every frontmost check answer None).
    out = (
        "[ NULL ]  [ NULL ]  \n    bundleID=[ NULL ] \n"
        "    pid = 727 !cgsConnection !signalled type=[ NULL ]\n"
    )
    assert lsappinfo_pid(out) == 727
    assert lsappinfo_pid('"parentpid"=1 ') is None
    assert lsappinfo_pid("") is None


@pytest.mark.parametrize(
    "exc",
    [
        OsInputUnavailable(
            "no window of PID 76803 received the calibration pointer move\n  miss: ..."
        ),
        HostUnavailable("pyobjc missing"),
        InjectionNotAllowed("global OS input is refused"),
        ForeignAppAlive("another termiHub process is alive"),
        GlobalInjectionRefused("frontmost window belongs to PID 1"),
    ],
)
def test_os_refusals_are_not_tested_never_failed(exc):
    reason = environment_reason(exc)
    assert reason is not None and reason.startswith("not tested: ")
    assert "\n" not in reason


@pytest.mark.parametrize("exc", [AssertionError("the left pane received the drop"),
                                 RuntimeError("Finder showed no window")])
def test_drop_failures_stay_failures(exc):
    assert environment_reason(exc) is None


def test_press_point_is_the_row_icon_not_the_name():
    path = ("AXWindow", "AXSplitGroup", "AXScrollArea", "AXOutline", "AXRow", "AXCell")
    field = AxNode("AXTextField", ("drop",), (1207.0, 173.0, 112.0, 18.0), path)
    assert press_point(field) == (1196.0, 182.0)
    icon = AxNode("AXImage", ("drop",), (300.0, 240.0, 64.0, 64.0), ("AXWindow", "AXList"))
    assert press_point(icon) == (332.0, 272.0)


def test_activation_point_is_empty_list_space_below_the_item():
    field = AxNode("AXTextField", ("drop",), (1207.0, 173.0, 112.0, 18.0), ("AXRow",))
    assert activation_point(field, (960.0, 73.0, 520.0, 320.0)) == (1263.0, 251.0)
    # A short window: stays inside it.
    assert activation_point(field, (960.0, 73.0, 520.0, 160.0)) == (1263.0, 203.0)


# A Finder window placed beside the test window, as in the 2026-12-15 pass (#8121).
PLACED = (960.0, 73.0, 520.0, 320.0)
LIST_PATH = ("AXWindow", "AXSplitGroup", "AXScrollArea", "AXOutline", "AXRow", "AXCell")
ICON_PATH = ("AXWindow", "AXSplitGroup", "AXScrollArea", "AXList", "AXGroup")
CHROME = (
    AxNode("AXStaticText", ("thub-finder-1",), (1150.0, 80.0, 120.0, 16.0), ("AXWindow",)),
    AxNode("AXStaticText", ("Favorites",), (970.0, 120.0, 60.0, 14.0), ("AXWindow", "AXOutline")),
)


def test_list_view_shape_picks_the_row_name():
    field = AxNode("AXTextField", ("retina finder drop",), (1207.0, 173.0, 112.0, 18.0), LIST_PATH)
    nodes = [*CHROME, field]
    assert pick_item(nodes, "retina finder drop", PLACED) == field
    assert shows_as_row(nodes, "retina finder drop")


def test_icon_view_shape_picks_the_icon_inside_the_window():
    icon = AxNode("AXImage", ("retina finder drop",), (1180.0, 150.0, 64.0, 64.0), ICON_PATH)
    label = AxNode(
        "AXTextField", ("retina finder drop",), (1170.0, 218.0, 84.0, 16.0), ICON_PATH
    )
    assert pick_item([*CHROME, label, icon], "retina finder drop", PLACED) == icon
    # the sidebar is an AXOutline too: icon view is not mistaken for list view
    assert not shows_as_row([*CHROME, label, icon], "retina finder drop")


def test_icon_kept_off_the_shrunk_window_is_named_in_the_miss():
    icon = AxNode("AXImage", ("retina finder drop",), (1600.0, 500.0, 64.0, 64.0), ICON_PATH)
    nodes = [*CHROME, icon]
    assert pick_item(nodes, "retina finder drop", PLACED) is None
    why = describe_miss(nodes, "retina finder drop", PLACED)
    assert item_containers(nodes) == ["AXList", "AXOutline"]
    assert "item containers: AXList, AXOutline" in why
    assert "AXImage in AXScrollArea/AXList/AXGroup" in why
    assert "outside the window" in why


def test_miss_without_any_match_lists_names_seen():
    why = describe_miss(list(CHROME), "retina finder drop", PLACED)
    assert why.startswith("2 named elements")
    assert "none names 'retina finder drop'" in why
    assert "'Favorites'" in why


def test_miss_reports_a_match_without_frame():
    node = AxNode("AXTextField", ("retina finder drop",), None, LIST_PATH)
    assert "(no frame)" in describe_miss([node], "retina finder drop", PLACED)


# Column view as Finder shows it on macOS 27 (dumped 2026-12-26, #8121): the file's
# column sits at the window's right edge, so its name runs past the window while
# its icon (16 pt, 20 pt left of the name) is in view.
COLUMN_PATH = (
    "AXWindow", "AXSplitGroup", "AXSplitGroup", "AXBrowser", "AXScrollArea", "AXScrollArea",
    "AXList", "AXGroup",
)
PREVIEW_PATH = ("AXWindow", "AXSplitGroup", "AXSplitGroup", "AXBrowser", "AXScrollArea",
                "AXScrollArea")
DUMPED = (100.0, 100.0, 520.0, 320.0)


def test_column_view_entry_clipped_by_the_window_edge_is_picked_by_its_icon():
    field = AxNode("AXTextField", ("retina finder drop",), (571.0, 173.0, 112.0, 18.0), COLUMN_PATH)
    preview = AxNode(
        "AXStaticText", ("retina finder drop",), (790.0, 390.0, 203.0, 20.0), PREVIEW_PATH
    )
    path_bar = AxNode(
        "AXStaticText", ("retina finder drop",), (0.0, 1117.0, 0.0, 0.0),
        ("AXWindow", "AXSplitGroup", "AXSplitGroup", "AXList"),
    )
    nodes = [*CHROME, path_bar, preview, field]
    assert pick_item(nodes, "retina finder drop", DUMPED) == field
    # pressed on the icon (551..567), not on the name (a press there renames)
    assert press_point(field) == (560.0, 182.0)


def test_column_view_entry_whose_icon_is_off_the_window_is_not_picked():
    field = AxNode("AXTextField", ("retina finder drop",), (640.0, 173.0, 112.0, 18.0), COLUMN_PATH)
    assert pick_item([field], "retina finder drop", DUMPED) is None


def test_column_preview_name_is_not_taken_for_an_entry():
    # The preview pane's name is in the browser too, but not beside an icon.
    preview = AxNode(
        "AXStaticText", ("retina finder drop",), (590.0, 390.0, 203.0, 20.0), PREVIEW_PATH
    )
    assert pick_item([preview], "retina finder drop", DUMPED) is None
    inside = AxNode("AXStaticText", ("drop",), (300.0, 300.0, 100.0, 20.0), PREVIEW_PATH)
    assert press_point(inside) == (350.0, 310.0)


def test_list_view_shape_dumped_on_macos_27_picks_the_row_name():
    # The outline is wider than the window (727 pt); the name cell is inside it.
    path = ("AXWindow", "AXSplitGroup", "AXSplitGroup", "AXScrollArea", "AXOutline", "AXRow",
            "AXCell")
    field = AxNode("AXTextField", ("retina finder drop",), (347.0, 200.0, 112.0, 18.0), path)
    assert pick_item([*CHROME, field], "retina finder drop", DUMPED) == field
    assert press_point(field) == (336.0, 209.0)


def test_icon_view_shape_dumped_on_macos_27_picks_the_icon():
    path = ("AXWindow", "AXSplitGroup", "AXSplitGroup", "AXScrollArea", "AXList", "AXList",
            "AXGroup")
    icon = AxNode("AXImage", ("retina finder drop",) * 3, (335.0, 180.0, 64.0, 64.0), path)
    assert pick_item([*CHROME, icon], "retina finder drop", DUMPED) == icon
    assert press_point(icon) == (367.0, 212.0)
