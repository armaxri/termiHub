"""Split-view creation, panel close, nested splits, divider resize and borders.

Covers SPLIT-01/03/06 on the Python bridge harness (#808). It checks the
``terminal-view-close-panel`` button (it renders only when ``allLeaves.length
> 1``) *and* counts leaves in the ``rootPanel``
tree via ``leaf_count()`` for a stronger structural check.

Also automates the manual layout items (#3693): dragging the split divider
resizes the panels (MT-UI-11 / MT-TAB-16) — asserted on both the stored split
``sizes`` and the rendered panel width/height — and the 1px ``--panel-border``
line between split panels (MT-UI-12/14/15), read as computed styles after a
left/right and a top/bottom split.

And the keyboard panel resize commands (#8865, #8883): **Grow / Shrink panel
width** and **Grow / Shrink panel height** run from the command palette on the
active (second) panel of a left/right and a top/bottom split, asserted on the
stored split ``sizes`` and both panels' rendered size; repeated **Shrink** stops
at the panel floor (``PANEL_MIN_SIZE``: 160 px wide, 96 px tall); and on macOS
``Cmd+Ctrl+<Arrow>`` pressed inside a focused terminal resizes the panel while
the shell never sees the arrow.
"""

import sys
from typing import Optional

import pytest

from termihub_harness import LayoutUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.ui.lookups import active_leaf

pytestmark = pytest.mark.integration

SPLIT_H = "terminal-view-split-horizontal"
SPLIT_V = "terminal-view-split-vertical"
NEW_TERMINAL = "terminal-view-new-terminal"
CLOSE_PANEL = "terminal-view-close-panel"
TRANSPARENT = ("transparent", "rgba(0, 0, 0, 0)")

MAC = sys.platform == "darwin"
#: Not a terminal, so xterm does not swallow the palette chord (as in windows.py).
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"
PALETTE_INPUT = "command-palette-input"
#: ``PANEL_MIN_SIZE`` in ``SplitView/evenPanels.ts``, by the resized dimension.
PANEL_FLOOR_PX = {"width": 160.0, "height": 96.0}
#: ``PANEL_RESIZE_STEP_PX``: one keyboard resize step.
RESIZE_STEP_PX = 24.0
#: Rendered-size slack for the panel's 1px border and sub-pixel layout.
PX_SLACK = 3.0
#: How long a resize that should not happen gets before the size counts as final.
NO_CHANGE_WAIT_S = 2.0
#: The split button and resize commands for each dimension.
RESIZE_CASES = {
    "width": (SPLIT_H, "Grow panel width", "Shrink panel width"),
    "height": (SPLIT_V, "Grow panel height", "Shrink panel height"),
}


def _px(value: str) -> float:
    """Parse a computed ``"123.5px"`` length."""
    return float(value.removesuffix("px"))


class TestSplitViews(TerminalUi, TabsUi, LayoutUi, SystemTest):
    def _reset_to_single_terminal(self) -> None:
        """Collapse any splits and leave exactly one terminal panel open."""
        self.close_all_tabs()
        self.ensure_terminal()
        self.wait(lambda: self.leaf_count() == 1, what="a single panel")

    @pytest.mark.smoke
    def test_split_creates_a_second_panel(self):
        self._reset_to_single_terminal()
        assert self.leaf_count() == 1
        assert not self.driver.exists(CLOSE_PANEL)

        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="a second panel")
        assert self.driver.get_state("rootPanel.type") == "split"
        assert self.driver.exists(CLOSE_PANEL)
        self.delay4user(2, reason="split into two panels")

    def test_close_panel_removes_a_panel(self):
        self._reset_to_single_terminal()
        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="a second panel")
        assert self.driver.exists(CLOSE_PANEL)

        self.driver.click(CLOSE_PANEL)
        self.wait(lambda: self.leaf_count() == 1, what="the panel to close")
        assert not self.driver.exists(CLOSE_PANEL)
        self.delay4user(2, reason="back to a single panel")

    def test_nested_splits_stack_up_and_unwind(self):
        self._reset_to_single_terminal()

        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="two panels")

        # Give the new panel a terminal, then split it again.
        self.driver.click(NEW_TERMINAL)
        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 3, what="three panels")
        assert self.driver.exists(CLOSE_PANEL)

        self.driver.click(CLOSE_PANEL)
        self.wait(lambda: self.leaf_count() == 2, what="two panels after one close")
        assert self.driver.exists(CLOSE_PANEL)

        self.close_all_tabs()

    # ── Divider resize (MT-UI-11 / MT-TAB-16) and split borders (MT-UI-12/14/15) ──
    def _split_settled(self, button: str) -> tuple[str, str]:
        """Split a single terminal via ``button``; return the settled leaf ids.

        Ids are read only once the layout has settled — a split's new panel id
        churns optimistic -> authoritative (#2705).
        """
        self._reset_to_single_terminal()
        self.driver.click(button)
        self.wait(lambda: self.leaf_count() == 2, what="a second panel")
        first, second = self.leaf_ids(self.settled_root_panel())
        return first, second

    def _first_size(self) -> float:
        """The first split child's stored size in percent (50 until a resize)."""
        # A split carries no `sizes` until its divider is first dragged, and a
        # `get_state` of an absent path raises rather than returning None (#4017),
        # so read the root and treat a missing `sizes` as the even default.
        root = self.driver.get_state("rootPanel")
        sizes = root.get("sizes") if isinstance(root, dict) else None
        return float(sizes[0]) if isinstance(sizes, list) and sizes else 50.0

    def _panel_px(self, panel_id: str, prop: str) -> float:
        return _px(self.driver.get_computed_style(prop, f"panel-content-{panel_id}"))

    def _assert_divider_resizes(self, button: str, prop: str, axis: str) -> None:
        first, second = self._split_settled(button)
        # The separator sits before the panel it precedes, keyed by that panel.
        handle = f"split-view-resize-handle-{second}"
        assert self.driver.exists(handle), "no divider to drag"

        def drag(delta: float) -> None:
            if axis == "x":
                self.driver.drag(handle, delta)
            else:
                self.driver.drag(handle, 0, delta)

        size_before = self._first_size()
        px_before = self._panel_px(first, prop)
        drag(-120)
        self.wait(
            lambda: self._first_size() < size_before - 5,
            what="the first panel to shrink",
        )
        # The stored `sizes` can land before the panel re-renders: on the Windows
        # nightly the store already held the new split while the DOM still had
        # the old width (#4017), so wait for the rendered size too.
        self.wait(
            lambda: self._panel_px(first, prop) < px_before,
            what=f"the first panel's rendered {prop} to shrink",
        )
        self.delay4user(2, reason="divider dragged towards the first panel")

        size_shrunk = self._first_size()
        drag(240)
        self.wait(
            lambda: self._first_size() > size_shrunk + 5, what="the first panel to grow"
        )
        self.wait(
            lambda: self._panel_px(first, prop) > px_before,
            what=f"the first panel's rendered {prop} to grow",
        )
        self.close_all_tabs()

    def test_dragging_the_vertical_divider_resizes_left_right_panels(self):
        self._assert_divider_resizes(SPLIT_H, "width", "x")

    def test_dragging_the_horizontal_divider_resizes_top_bottom_panels(self):
        self._assert_divider_resizes(SPLIT_V, "height", "y")

    def _assert_border(self, panel_id: str, side: str) -> None:
        tid = f"panel-content-{panel_id}"
        style = self.driver.get_computed_style
        assert style(f"border-{side}-width", tid) == "1px"
        assert style(f"border-{side}-style", tid) == "solid"
        assert style(f"border-{side}-color", tid) not in TRANSPARENT

    def test_left_right_split_draws_a_1px_border_between_panels(self):
        _, right = self._split_settled(SPLIT_H)
        # The right panel's left edge is the line between the two panels.
        self._assert_border(right, "left")
        self.delay4user(2, reason="1px line between left and right panels")
        self.close_all_tabs()

    def test_top_bottom_split_draws_a_1px_border_between_panels(self):
        top, bottom = self._split_settled(SPLIT_V)
        # The bottom panel's top edge is the line between the two panels; the top
        # panel has no top border (nothing above it to separate from).
        self._assert_border(bottom, "top")
        assert (
            self.driver.get_computed_style("border-top-width", f"panel-content-{top}")
            == "0px"
        )
        self.delay4user(2, reason="1px line between top and bottom panels")
        self.close_all_tabs()

    # ── Keyboard panel resize commands (#8865 / #8883) ──
    def _second_size(self) -> float:
        """The second split child's stored size in percent."""
        return 100.0 - self._first_size()

    def _run_palette_command(self, label: str) -> None:
        """Run the registry command ``label`` from the command palette.

        Opens the palette with its real chord on a control that is not a
        terminal, as ``move_all_tabs_via_palette`` does, filters by the label and
        clicks the command's row (``command-palette-item-command:<action>``).
        """
        action = label.lower().replace(" ", "-")
        item = f"command-palette-item-command:{action}"
        self.driver.press_key(
            "p", SHORTCUT_FOCUS_TARGET, meta=MAC, ctrl=not MAC, shift=not MAC
        )
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, label)
        self.wait(
            lambda: self.driver.exists(item), what=f"the palette's {label} command"
        )
        self.driver.click(item)
        self.wait(
            lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close"
        )

    def _split_active_second(self, dimension: str) -> tuple[str, str]:
        """Split for ``dimension``; return the leaf ids once the second is active."""
        first, second = self._split_settled(RESIZE_CASES[dimension][0])
        # A split makes its new (second) panel the active one; the commands act on it.
        self.wait(
            lambda: self.driver.get_state("activePanelId") == second,
            what="the new panel to be active",
        )
        return first, second

    def _changed_size(self, before: float, timeout: float) -> Optional[float]:
        """The second panel's stored size once it differs from ``before``, else None."""
        try:
            return self.wait(
                lambda: (lambda s: s if abs(s - before) > 0.01 else None)(
                    self._second_size()
                ),
                timeout=timeout,
                what="the panel's stored size to change",
            )
        except AssertionError:
            return None

    def _assert_palette_resizes(self, dimension: str) -> None:
        _, grow, shrink = RESIZE_CASES[dimension]
        first, second = self._split_active_second(dimension)

        size_before = self._second_size()
        first_px = self._panel_px(first, dimension)
        second_px = self._panel_px(second, dimension)

        self._run_palette_command(grow)
        self.wait(
            lambda: self._second_size() > size_before + 0.1,
            what="the active panel's stored size to grow",
        )
        # The stored `sizes` can land before the DOM re-renders (#4017).
        self.wait(
            lambda: self._panel_px(second, dimension) > second_px + 1,
            what=f"the active panel's rendered {dimension} to grow",
        )
        self.wait(
            lambda: self._panel_px(first, dimension) < first_px - 1,
            what=f"the other panel's rendered {dimension} to shrink",
        )
        grown = self._second_size()
        grown_px = self._panel_px(second, dimension)
        # One step is PANEL_RESIZE_STEP_PX, not a percentage of the window.
        assert abs((grown_px - second_px) - RESIZE_STEP_PX) <= PX_SLACK, (
            f"grew by {grown_px - second_px:.1f}px, expected one {RESIZE_STEP_PX:.0f}px step"
        )
        self.delay4user(2, reason=f"{grow} from the palette")

        self._run_palette_command(shrink)
        self.wait(
            lambda: self._second_size() < grown - 0.1,
            what="the active panel's stored size to shrink",
        )
        self.wait(
            lambda: self._panel_px(second, dimension) < grown_px - 1,
            what=f"the active panel's rendered {dimension} to shrink",
        )
        self.wait(
            lambda: abs(self._panel_px(first, dimension) - first_px) <= PX_SLACK,
            what=f"the other panel's {dimension} to come back",
        )
        self.delay4user(2, reason=f"{shrink} from the palette")
        self.close_all_tabs()

    def test_palette_grows_and_shrinks_panel_width(self):
        self._assert_palette_resizes("width")

    def test_palette_grows_and_shrinks_panel_height(self):
        self._assert_palette_resizes("height")

    def _assert_shrink_stops_at_floor(self, dimension: str) -> None:
        _, _, shrink = RESIZE_CASES[dimension]
        _, second = self._split_active_second(dimension)
        floor = PANEL_FLOOR_PX[dimension]

        # Drag the divider to about three steps above the floor, so a handful of
        # palette runs reach it (the drag itself stops at the floor too).
        handle = f"split-view-resize-handle-{second}"
        excess = self._panel_px(second, dimension) - (floor + 3 * RESIZE_STEP_PX)
        if excess > 0:
            if dimension == "width":
                self.driver.drag(handle, excess)
            else:
                self.driver.drag(handle, 0, excess)
            self.wait(
                lambda: (
                    self._panel_px(second, dimension)
                    < floor + 4 * RESIZE_STEP_PX + PX_SLACK
                ),
                what=f"the active panel's {dimension} to near its floor",
            )

        shrinks = 0
        size = self._second_size()
        for _ in range(12):
            self._run_palette_command(shrink)
            changed = self._changed_size(size, NO_CHANGE_WAIT_S)
            if changed is None:
                break
            shrinks += 1
            size = changed
            assert self._panel_px(second, dimension) >= floor - PX_SLACK, (
                f"the panel shrank below its {floor:.0f}px floor"
            )
        else:
            pytest.fail(f"{shrink} never stopped shrinking the panel")
        assert shrinks >= 1, f"{shrink} did nothing above the floor"
        self.wait(
            lambda: abs(self._panel_px(second, dimension) - floor) <= PX_SLACK,
            what=f"the active panel to rest at its {floor:.0f}px floor",
        )
        self.delay4user(2, reason=f"{shrink} stopped at the {floor:.0f}px floor")
        self.close_all_tabs()

    def test_repeated_shrink_width_stops_at_the_panel_floor(self):
        self._assert_shrink_stops_at_floor("width")

    def test_repeated_shrink_height_stops_at_the_panel_floor(self):
        self._assert_shrink_stops_at_floor("height")

    @pytest.mark.skipif(not MAC, reason="Cmd+Ctrl+Arrow is bound on macOS only")
    def test_mac_shortcut_resizes_from_a_focused_terminal(self):
        _, second = self._split_active_second("width")
        self.ensure_terminal_in_active_panel()
        leaf = active_leaf(self.driver) or {}
        assert leaf.get("id") == second
        tab = leaf["activeTabId"]
        size_before = self._second_size()
        second_px = self._panel_px(second, "width")

        # Type `echo 1`, press Shrink panel width (Cmd+Ctrl+Left) in the
        # terminal, then type `2`. Had the shell received the Left arrow, the
        # line would read `echo 21`; it must run `echo 12`.
        for char in "echo 1":
            self.driver.terminal_key(char, tab)
        self.driver.terminal_key("ArrowLeft", tab, meta=True, ctrl=True)
        self.wait(
            lambda: self._second_size() < size_before - 0.1,
            what="Cmd+Ctrl+Left to shrink the panel from the terminal",
        )
        self.wait(
            lambda: self._panel_px(second, "width") < second_px - 1,
            what="the active panel's rendered width to shrink",
        )
        self.driver.terminal_key("2", tab)
        self.driver.terminal_key("Enter", tab)
        text = self.wait_for_line_then_prompt("12")
        lines = [line.strip() for line in text.splitlines()]
        assert "21" not in lines, "the terminal received the Left arrow"

        shrunk = self._second_size()
        self.driver.terminal_key("ArrowRight", tab, meta=True, ctrl=True)
        self.wait(
            lambda: self._second_size() > shrunk + 0.1,
            what="Cmd+Ctrl+Right to grow the panel from the terminal",
        )
        assert self.driver.get_state("activePanelId") == second
        self.delay4user(2, reason="Cmd+Ctrl+Arrow resized the panel from the terminal")
        self.close_all_tabs()
