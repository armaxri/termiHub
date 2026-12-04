"""`-` is a hyphen and `:` is full weight in the real web view (#6380).

The user saw `2026-12-04` as `2026–12–04` with faint colons in a Windows
terminal: MesloLGS (Menlo's design, the old default face) draws its hyphen
across 86 % of the advance, which filled xterm's floored cell at 1x / 1.5x,
and the WebGL renderer kept glyphs it had rasterised before the web font
loaded. This grade prints a log line in the default local shell with the
default font settings, captures the app's own window (by PID, see
:mod:`termihub_harness.window_capture`; the WebGL readback on macOS) and
grades the painted row with :mod:`termihub_harness.glyph_geometry`: each
hyphen's ink under 60 % of its cell and touching no neighbour, each colon at
least one period's ink. The WebGL renderer first (where the web view has
WebGL), then the DOM renderer after a real WebGL context loss.

Runs in the display-critical lane on every OS: WebView2, WKWebView and
WebKitGTK at the runner's own scale, plus a scaled pass (Linux
``GDK_SCALE=2``; Windows ``--force-device-scale-factor=1.5``) where
``TERMIHUB_EXPECT_DEVICE_PIXEL_RATIO`` fails the grade if the scale did not
take. The per-PR twin in headless Chromium is tests/visual/terminalGlyphs*.spec.ts.
"""

from __future__ import annotations

from typing import Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.glyph_geometry import UnpaintedRow, grade_glyphs, measure_row
from termihub_harness.ui.native_capture import NativeCaptureUi, TerminalCapture
from termihub_harness.ui.os_drop import check_device_pixel_ratio

pytestmark = [
    pytest.mark.integration,
    # The Linux window capture finds the app window with xdotool (#5340).
    pytest.mark.requires_tools("xdotool", platforms=("linux",)),
]

#: The graded line: hyphens between digits and letters, colons, periods.
SAMPLE = '2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"'
#: Prints SAMPLE in bash, zsh and PowerShell alike (it holds no single quote).
PRINT_SAMPLE = f"echo '{SAMPLE}'"


class TestTerminalGlyphGeometry(
    NativeCaptureUi, TerminalUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest
):
    """The painted hyphen and colon of the default terminal font."""

    def reset_before_rerun(self) -> None:
        self.reset_tabs()

    def _shell(self) -> str:
        """A fresh default local shell; return its tab id."""
        self.close_all_tabs()
        name = unique_name("glyphs")
        self.switch_to_connections_sidebar()
        self.create_local_connection(name, connect=True)
        tab = self.wait(lambda: self.find_tab(name), what=f"the {name!r} tab")["id"]
        self.wait(lambda: self.driver.read_terminal(tab).strip(), what="the shell prompt")
        return tab

    def _print_sample(self, tab: str) -> int:
        """Print SAMPLE and return the buffer line of its output row."""
        before = {r["y"] for r in self.driver.read_terminal_cells(SAMPLE, tab_id=tab)}
        self.wait(
            lambda: self.driver.terminal_input(PRINT_SAMPLE, tab) is None,
            what="the shell to accept the echo",
        )

        def output_row() -> Optional[tuple[int]]:
            rows = self.driver.read_terminal_cells(SAMPLE, tab_id=tab)
            fresh = [r["y"] for r in rows if r["text"].startswith(SAMPLE) and r["y"] not in before]
            return (max(fresh),) if fresh else None  # a tuple: line 0 is falsy

        return self.wait(output_row, what="the sample line")[0]

    def _grade(self, tab: str, y: int, renderer: str) -> None:
        def grade(cap: TerminalCapture):
            if not cap.row_visible(y):
                return None, [], "the sample row scrolled out of the viewport"
            rect = cap.buffer_cell_rect(0, y, len(SAMPLE))
            try:
                cells = measure_row(
                    cap.frame.crop(rect), SAMPLE, cap.cell_size[0], cap.background
                )
            except UnpaintedRow as exc:
                return None, [rect], str(exc)
            verdict = grade_glyphs(cells)
            detail = (
                f"{renderer} at {cap.mapping.scale}x, cell {cap.cell_size[0]:.2f}px: "
                f"hyphen {verdict.hyphen_width_ratio:.0%} of its cell, colon "
                f"{verdict.colon_to_period:.2f}x a period; {verdict.failures}"
            )
            return not verdict.failures, [rect], detail

        self.wait_for_terminal_paint(
            grade, what=f"a hyphen and full-weight colon ({renderer})", tab_id=tab
        )

    def test_hyphen_and_colon_paint_true_on_both_renderers(self):
        """#6380: the default font paints `-` as a hyphen and `:` at full weight."""
        tab = self._shell()
        measure = self.driver.measure_terminal(tab)
        check_device_pixel_ratio(measure["page"])
        if measure.get("renderer") == "webgl":
            self._grade(tab, self._print_sample(tab), "webgl")
            assert self.driver.lose_terminal_webgl_context(tab) is True
        self.wait(
            lambda: self.driver.measure_terminal(tab).get("renderer") == "dom",
            timeout=30,
            what="the DOM renderer",
        )
        self._grade(tab, self._print_sample(tab), "dom")
