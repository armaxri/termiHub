"""Product run: a file drop near the split divider on two displays of different scale (MT-NIN-03).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Needs two monitors with different scale factors (a Retina
screen at 2 and an external one at 1); with fewer it records *not tested*.

The test window is moved onto each monitor through the test bridge
(``moveWindow``, #7064), and the run checks the window, its scale factor and
the page's ``devicePixelRatio`` really changed. Two local shells sit side by
side; a file dragged in just right of the divider must highlight only the
right pane and land, quoted, only in the right pane's prompt, on both screens.

The drag is synthesised as Tauri's drag-drop events (the same path a real OS
drop takes into the page, :class:`~termihub_harness.OsDropUi`), positioned
the way macOS reports them (logical points). That grades the app's half at
scale 1 and 2: the hit test of the drop position against the panes after a
scale change. AppKit's own point conversion is not exercised; the real-drag
grade of that half is ``test_os_file_drop_xdnd.py`` (X11) and, on macOS,
``test_product_run_finder_drop.py`` (a real Finder drag on the Retina display, #5093).
"""

from __future__ import annotations

import re
import sys
import time
from pathlib import Path

import pytest

from termihub_harness import LayoutUi, OsDropUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.second_display import (
    monitors_by_scale,
    on_monitor_problems,
    placement_on,
)
from termihub_harness.ui.terminal import NEW_TERMINAL
from termihub_harness.ui.windows import window_tabs
from termihub_harness.window_layout import WindowGeometry

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.hands_on("mac"),  # #7639
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform != "darwin", reason="MT-NIN-03 is graded on macOS here"),
]

SPLIT_H = "terminal-view-split-horizontal"
#: Just right of the divider: 3 % into the right pane.
NEAR_DIVIDER = 0.03
QUIET = 1.5


def _overlay(panel_id: str) -> str:
    return f"panel-file-drag-overlay-{panel_id}"


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text)


class TestProductRunSecondDisplay(ProductRunUi, OsDropUi, LayoutUi, TerminalUi, TabsUi, SystemTest):
    phase = "Second display"
    state: dict = {}

    def _geometry(self) -> WindowGeometry:
        return WindowGeometry.from_bridge(self.driver.window_geometry())

    def test_00_panes(self):
        with self.step(
            "display.panes",
            "Two local terminals side by side",
            expect="two local shell panes split left / right",
        ):
            monitors = monitors_by_scale(self._geometry().monitors)
            self.evidence(f"monitors by scale: {[(m.scale, str(m.work_area)) for m in monitors]}")
            if len(monitors) < 2:
                raise pytest.skip.Exception(
                    "needs two displays with different scale factors (one Retina, one at 1x)"
                )
            self.state["monitors"] = monitors
            self.state["home"] = self._geometry().outer
            self.close_all_tabs()
            self.ensure_terminal()
            self.driver.click(SPLIT_H)
            self.wait(lambda: self.leaf_count() == 2, what="two panes")
            self.driver.click(NEW_TERMINAL)
            left = self.wait(lambda: (window_tabs(self.driver) or [None])[0], what="the left tab")
            left_panel = self.panel_of_tab(left["id"])
            right = self.wait(
                lambda: next((t for t in window_tabs(self.driver)
                              if self.panel_of_tab(t["id"]) != left_panel), None),
                what="a shell in the right pane",
            )
            for tab in (left, right):
                self.wait(lambda t=tab: self.driver.read_terminal(t["id"]).strip(),
                          what="a shell prompt")
            self.state["panes"] = (left["id"], left_panel, right["id"], self.panel_of_tab(right["id"]))
            dropped = Path(self.recorder.run_dir) / "drop-me-nin03.txt"
            dropped.write_text("MT-NIN-03 drop\n", encoding="utf-8")
            self.state["file"] = dropped

    def _drop_on(self, index: int) -> None:
        self.require("display.panes")
        monitor = self.state["monitors"][index]
        left, left_panel, right, right_panel = self.state["panes"]
        self.driver.move_window(*placement_on(monitor, self._geometry().outer))
        last: list[str] = []

        def arrived() -> bool:
            nonlocal last
            dpr = self.driver.os_input_probe().get("devicePixelRatio")
            last = on_monitor_problems(self._geometry(), monitor, float(dpr) if dpr else None)
            return not last

        try:
            self.wait(arrived, timeout=15.0, interval=0.5, what=f"the window on the {monitor.scale}x display")
        except AssertionError as exc:
            raise AssertionError(f"{exc}: {'; '.join(last)}") from None
        geometry = self._geometry()
        self.evidence(f"window {geometry.outer} at scale {geometry.scale} on {monitor.work_area}")
        dropped = self.state["file"]
        target = f"terminal-renderer-{right}"
        point = self.os_drop_point(target, NEAR_DIVIDER, 0.5)
        self.evidence(f"drop at webview {point} (screen {geometry.client_to_screen(point['x'], point['y'])})")

        def overlays() -> tuple[bool, bool]:
            return self.driver.exists(_overlay(left_panel)), self.driver.exists(_overlay(right_panel))

        self.os_drag_enter(target, [dropped], fx=NEAR_DIVIDER)
        self.wait(lambda: overlays() == (False, True), what="only the right pane highlighted")
        self.shot(label="hover")
        before_left = self.driver.read_terminal(left)
        self.os_drop(target, [dropped], fx=NEAR_DIVIDER)
        self.wait(lambda: _squash(dropped.name) in _squash(self.driver.read_terminal(right)),
                  what="the dropped path at the right pane's prompt")
        time.sleep(QUIET)
        assert self.driver.read_terminal(left) == before_left, "the left pane received the drop"
        assert overlays() == (False, False), "a highlight stayed after the drop"
        self.shot(label="dropped")
        self.driver.terminal_key("u", right, ctrl=True)  # clear the line

    def test_10_drop_each_scale(self):
        try:
            for index, label in ((0, "low"), (1, "high")):
                monitors = self.state.get("monitors") or []
                scale = monitors[index].scale if len(monitors) > index else "?"
                with self.step(
                    f"display.drop.{label}-scale",
                    f"On the {scale}x display a drop just right of the divider lands in the right "
                    "pane only",
                    expect="the two panes, the right one with the dropped file's quoted path at "
                    "its prompt, the left one unchanged",
                ):
                    self._drop_on(index)
        finally:
            home = self.state.get("home")
            if home is not None:
                self.driver.move_window(home.x, home.y)
