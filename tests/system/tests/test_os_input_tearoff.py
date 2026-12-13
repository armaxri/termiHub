"""Automated OS-input grades: tab tear-off across windows with real drags (#7064).

#7059 made a tab released outside its window land where the pointer is:

- over another termiHub window, the tab moves into that window;
- over empty desktop, a new window opens under the pointer, sized like its
  source window and clamped onto the monitor's work area;
- the only tab of a secondary window moves that window to the pointer, or,
  dropped onto another window, joins it and the empty window closes.

Its unit tests cover the drop resolution, the tear-off plan and the Rust
geometry. These grades drive the real thing: the **real** OS pointer drags a
live tab (:mod:`termihub_harness.os_input`), and the bridge's
``windowGeometry`` / ``moveWindow`` verbs lay the windows out and read back
where each one ended up. The expected rect comes from
:mod:`termihub_harness.window_layout`, which mirrors the backend's placement
rule and is graded app-free in ``test_window_layout.py``.

Every grade asserts window labels, session ids and window rects: the moved
tab keeps its backend session (and its scrollback), no window appears or
disappears that should not, and a placed window lies under the release point,
fully on the work area, at the expected corner.

Integration lane (nightly), in the OS-input step that has the desktop to
itself. On a developer machine the suite skips unless
``TERMIHUB_OS_INPUT_GLOBAL=1`` says nothing else is on the display: it moves
the real pointer.
"""

from __future__ import annotations

import uuid
from typing import Any, Optional

import pytest

from termihub_harness import OsInputUi, SystemTest, TabsUi, TerminalUi, WindowsUi
from termihub_harness.bridge import Driver
from termihub_harness.os_input import OsWindow, ScreenMapper
from termihub_harness.shell import ShellCommands
from termihub_harness.ui.os_input_ui import linux_window_manager
from termihub_harness.ui.terminal import NEW_TERMINAL
from termihub_harness.ui.windows import CLOSE_DIALOG_END, find_tab_by_session, window_tabs
from termihub_harness.window_layout import (
    Point,
    Rect,
    ScreenUnits,
    WindowGeometry,
    expected_placement,
    free_point,
    placement_problems,
    unclamped_placement,
)

pytestmark = [
    pytest.mark.integration,
    # The suite starts openbox and injects with xdotool on the Xvfb display (#5340).
    pytest.mark.requires_tools("openbox", "xprop", "xdotool", platforms=("linux",)),
]

#: Both windows at the app's minimum inner size, to leave the most screen room.
WINDOW_SIZE = (800, 600)
#: Logical pixels between a release point and any window edge it must miss.
MARGIN = 24
#: Logical pixels between the main window and a second one laid out beside it.
GAP = 16
#: Logical pixels a window rect may differ from the expected one (window
#: managers round a requested position to their frame).
TOLERANCE = 8


@pytest.fixture(scope="class", autouse=True)
def _window_manager():
    with linux_window_manager():
        yield


def _marker(tag: str) -> str:
    return f"TEAR_{tag}_{uuid.uuid4().hex[:8]}"


class TestOsTabTearOff(OsInputUi, TerminalUi, TabsUi, WindowsUi, SystemTest):
    """Real tab drags between windows and onto the desktop, graded from window rects."""

    # ── Geometry ─────────────────────────────────────────────────────────────
    @staticmethod
    def _geometry(driver: Driver) -> WindowGeometry:
        return WindowGeometry.from_bridge(driver.window_geometry())

    @staticmethod
    def _tol(geometry: WindowGeometry) -> float:
        return TOLERANCE * geometry.scale

    def _settled(
        self, driver: Driver, what: str, *, away_from: Optional[Rect] = None
    ) -> WindowGeometry:
        """``driver``'s geometry once two reads in a row agree (and it left ``away_from``)."""
        last: list[Optional[WindowGeometry]] = [None]

        def read() -> Optional[WindowGeometry]:
            now = self._geometry(driver)
            before, last[0] = last[0], now
            if away_from is not None and now.outer == away_from:
                return None
            return now if before is not None and before.outer == now.outer else None

        return self.wait(read, what=what)

    def _sized(self, driver: Driver) -> WindowGeometry:
        """``driver``'s geometry once its webview has :data:`WINDOW_SIZE` and holds still."""

        def at_size() -> Optional[WindowGeometry]:
            now = self._geometry(driver)
            want = (WINDOW_SIZE[0] * now.scale, WINDOW_SIZE[1] * now.scale)
            tol = self._tol(now)
            if abs(now.inner.width - want[0]) > tol or abs(now.inner.height - want[1]) > tol:
                return None
            return now

        what = f"window {driver.window_label!r} at {WINDOW_SIZE[0]}x{WINDOW_SIZE[1]}"
        self.wait(at_size, what=what)
        return self._settled(driver, what)

    def _move(self, driver: Driver, x: int, y: int) -> WindowGeometry:
        """Move ``driver``'s window frame to ``(x, y)`` and wait until it is there."""
        driver.move_window(x, y)

        def there() -> Optional[WindowGeometry]:
            now = self._geometry(driver)
            tol = self._tol(now)
            return now if abs(now.outer.x - x) <= tol and abs(now.outer.y - y) <= tol else None

        return self.wait(there, what=f"window {driver.window_label!r} to move to ({x}, {y})")

    # ── Layout ───────────────────────────────────────────────────────────────
    def _close_other_windows(self) -> None:
        """Close every window but main (ending its shells) so each grade starts alike."""
        for label in [label for label in self.driver.windows() if label != "main"]:
            other = self.driver.window(label)
            other.close_window()
            self.wait(
                lambda label=label, other=other: (
                    label not in self.driver.windows() or other.exists(CLOSE_DIALOG_END)
                ),
                what=f"window {label!r} or its close dialog",
            )
            if label in self.driver.windows():
                other.click(CLOSE_DIALOG_END)
            self.wait(
                lambda label=label: label not in self.driver.windows(),
                what=f"window {label!r} to close",
            )

    def _layout_main(self) -> tuple[WindowGeometry, ScreenMapper, ScreenUnits]:
        """Main alone, at its minimum size in the work area's top-left corner.

        Returns its geometry, its calibrated mapper and the units that turn the
        geometry's physical pixels into the OS-input backend's screen units.
        """
        osi = self.os_input()
        self._close_other_windows()
        self.driver.resize_window(*WINDOW_SIZE)
        area = self._sized(self.driver).work_area()
        self._move(self.driver, area.x, area.y)
        main = self._settled(self.driver, "the main window in the corner")
        screen = self.os_activate()
        per_os = 1.0 if osi.scale_is_device_pixel_ratio else main.scale
        units = ScreenUnits.calibrated(
            per_os, screen.to_screen(100, 100), main.client_to_screen(100, 100)
        )
        return main, screen, units

    def _main_tabs(self, count: int, marker: str) -> tuple[dict[str, Any], str]:
        """``count`` shells in main; the last one echoed ``marker``. Its tab and session."""
        self.close_all_tabs()
        self.wait(lambda: self.tab_count() == 0, what="every tab to close")
        self.ensure_terminal()
        while self.tab_count() < count:
            have = self.tab_count()
            self.driver.click(NEW_TERMINAL)
            self.wait(lambda have=have: self.tab_count() == have + 1, what=f"{have + 1} tabs")
        tab = window_tabs(self.driver)[-1]
        session = self.live_session_id(self.driver, tab["id"])
        self.run_command(ShellCommands.for_host().echo_marker(marker))
        self.wait_for_output(marker, tab_id=tab["id"])
        return tab, session

    def _second_window(self, marker: str) -> tuple[Driver, dict[str, Any], str]:
        """A second window at the minimum size with one shell that echoed ``marker``."""
        second = self.open_new_window()
        second.click(NEW_TERMINAL)
        tab = self.wait(lambda: (window_tabs(second) or [None])[0], what="a shell in window B")
        session = self.live_session_id(second, tab["id"])
        self.wait(lambda: second.read_terminal(tab["id"]).strip(), what="window B's prompt")
        self.echo_in_terminal(second, tab["id"], marker)
        second.resize_window(*WINDOW_SIZE)
        return second, tab, session

    def _beside(self, second: Driver, main: WindowGeometry) -> WindowGeometry:
        """Lay window B out just right of main, top edges aligned (it may run off screen)."""
        self._sized(second)
        return self._move(second, main.outer.right + round(GAP * main.scale), main.outer.y)

    def _tab_exposed(
        self, second: Driver, tab_id: str, main: WindowGeometry
    ) -> tuple[WindowGeometry, Point]:
        """Lay window B out so its tab sits right of main, and return a point on that tab.

        Main is pinned always-on-top in test mode (#957), so only the part of B
        outside main's frame takes the press. The point is in physical pixels.
        """
        b = self._sized(second)
        area = main.work_area()
        strip = Rect(main.outer.right, area.y, area.right - main.outer.right, area.height)
        rect = second.os_input_probe(f"tab-{tab_id}")["rect"]
        centre_x = b.client_to_screen(rect["left"] + rect["width"] / 2, 0)[0]
        b = self._move(second, round(b.outer.x + strip.center[0] - centre_x), main.outer.y)
        rect = second.os_input_probe(f"tab-{tab_id}")["rect"]
        left, top = b.client_to_screen(rect["left"], rect["top"])
        tab = Rect(
            round(left), round(top), round(rect["width"] * b.scale), round(rect["height"] * b.scale)
        )
        visible = tab.intersect(area)
        point = free_point(visible, [main.outer], margin=2 * b.scale) if visible else None
        assert point is not None, (
            f"window B's tab {tab} has no part outside the main window {main.outer} "
            f"on the work area {area}"
        )
        return b, point

    def _activate(self, b: WindowGeometry, units: ScreenUnits, main: OsWindow) -> None:
        """Bring window B's frame to the front (main stays pinned above it)."""
        osi = self.os_input()
        cx, cy = units.to_os(b.outer.center)
        others = [w for w in osi.windows() if w.handle != main.handle]
        assert others, f"window B has no OS window (main is {main})"
        window = min(others, key=lambda w: (w.center[0] - cx) ** 2 + (w.center[1] - cy) ** 2)
        osi.activate(window=window)

    # ── Journeys ─────────────────────────────────────────────────────────────
    def test_tab_dropped_on_another_window_moves_there_with_its_session(self):
        """A live tab dragged from main and released over window B moves into B:
        same session id and scrollback, no new window, neither window moves."""
        osi = self.os_input()
        try:
            main, screen, units = self._layout_main()
            marker = _marker("JOIN")
            moved, session = self._main_tabs(2, marker)
            second, b_tab, b_session = self._second_window(_marker("B"))
            b = self._beside(second, main)
            visible = b.outer.intersect(main.work_area())
            release = (
                free_point(visible, [main.outer], margin=MARGIN * main.scale) if visible else None
            )
            assert release is not None, (
                f"window B {b.outer} shows no part outside main {main.outer} to release on"
            )
            labels = set(self.driver.windows())
            assert labels == {"main", second.window_label}

            screen = self.os_activate()
            osi.drag(screen.point(f"tab-{moved['id']}"), units.to_os(release))

            tab = self.wait(
                lambda: find_tab_by_session(second, session),
                what=f"session {session} in window {second.window_label!r}",
            )
            self.wait_for_terminal_text(second, tab["id"], marker)
            assert find_tab_by_session(self.driver, session) is None, "the tab stayed in main"
            assert set(self.driver.windows()) == labels, "the drop opened or closed a window"
            assert [t.get("sessionId") for t in window_tabs(second)] == [b_session, session]
            assert len(window_tabs(self.driver)) == 1
            tol = self._tol(main)
            for driver, before in ((self.driver, main), (second, b)):
                after = self._geometry(driver).outer
                dx, dy = abs(after.x - before.outer.x), abs(after.y - before.outer.y)
                still = dx <= tol and dy <= tol
                assert still, f"window {driver.window_label!r} moved from {before.outer} to {after}"
            assert b_tab["id"] in {t["id"] for t in window_tabs(second)}
        finally:
            self._close_other_windows()

    def test_tab_torn_off_onto_desktop_opens_under_pointer_on_the_monitor(self):
        """A live tab released over empty desktop near the work area's bottom-right
        corner opens a new window with its session, sized like main, under the
        release point and clamped fully onto the work area."""
        osi = self.os_input()
        try:
            main, screen, units = self._layout_main()
            marker = _marker("NEW")
            moved, session = self._main_tabs(2, marker)
            area = main.work_area()
            release = free_point(area, [main.outer], margin=MARGIN * main.scale, prefer=(1.0, 1.0))
            assert release is not None, (
                f"the work area {area} leaves no room outside the main window {main.outer}"
            )
            size = (main.outer.width, main.outer.height)
            expected = expected_placement(release, size, main.scale, main.monitors)
            unclamped = unclamped_placement(release, size, main.scale)
            assert expected != unclamped, (
                f"a release at {release} fits {unclamped} on {area} unclamped: pick a point "
                "that tests the clamp"
            )
            labels = set(self.driver.windows())

            osi.drag(screen.point(f"tab-{moved['id']}"), units.to_os(release))

            new = self.wait(lambda: set(self.driver.windows()) - labels, what="the torn-off window")
            (label,) = new
            torn = self.driver.window(label)
            tab = self.wait(
                lambda: find_tab_by_session(torn, session), what=f"session {session} in {label!r}"
            )
            self.wait_for_terminal_text(torn, tab["id"], marker)
            assert find_tab_by_session(self.driver, session) is None, "the tab stayed in main"
            assert len(window_tabs(self.driver)) == 1
            placed = self._settled(torn, f"window {label!r} in place")
            problems = placement_problems(
                placed.outer, release, expected, placed.monitors, self._tol(main)
            )
            assert not problems, (
                f"window {label!r} torn off at {release} (main {main.outer}, work area {area}, "
                f"unclamped {unclamped}): " + "; ".join(problems)
            )
        finally:
            self._close_other_windows()

    def test_only_tab_of_secondary_window_dropped_on_desktop_moves_that_window(self):
        """Window B's only tab released over empty desktop moves window B there
        (same label, same tab and session, no new window), placed under the
        release point and fully on the work area."""
        osi = self.os_input()
        try:
            main, screen, units = self._layout_main()
            self._main_tabs(1, _marker("MAIN"))
            marker = _marker("MOVE")
            second, b_tab, b_session = self._second_window(marker)
            b, start = self._tab_exposed(second, b_tab["id"], main)
            area = main.work_area()
            release = free_point(
                area, [main.outer, b.outer], margin=MARGIN * b.scale, prefer=(0.25, 1.0)
            )
            assert release is not None, (
                f"the work area {area} leaves no desktop outside main {main.outer} and "
                f"window B {b.outer}"
            )
            expected = expected_placement(
                release, (b.outer.width, b.outer.height), b.scale, b.monitors
            )
            labels = set(self.driver.windows())

            self._activate(b, units, screen.window)
            osi.drag(units.to_os(start), units.to_os(release))

            moved = self._settled(second, "window B to move", away_from=b.outer)
            problems = placement_problems(
                moved.outer, release, expected, moved.monitors, self._tol(b)
            )
            assert not problems, (
                f"window B moved from {b.outer} for a release at {release} (work area "
                f"{area}): " + "; ".join(problems)
            )
            assert set(self.driver.windows()) == labels, "the drop opened or closed a window"
            assert [(t["id"], t.get("sessionId")) for t in window_tabs(second)] == [
                (b_tab["id"], b_session)
            ]
            assert marker in second.read_terminal(b_tab["id"])
            assert len(window_tabs(self.driver)) == 1
        finally:
            self._close_other_windows()

    def test_only_tab_of_secondary_window_dropped_on_main_joins_it_and_closes_the_window(
        self,
    ):
        """Window B's only tab released over main moves into main with its session
        and scrollback, and the emptied window B closes."""
        osi = self.os_input()
        try:
            main, screen, units = self._layout_main()
            self._main_tabs(1, _marker("MAIN"))
            marker = _marker("CLOSE")
            second, b_tab, b_session = self._second_window(marker)
            label = second.window_label
            b, start = self._tab_exposed(second, b_tab["id"], main)
            on_screen = main.outer.intersect(main.work_area()) or main.outer
            release = free_point(on_screen, [b.outer], margin=MARGIN * main.scale)
            assert release is not None, f"main {main.outer} shows no part outside B {b.outer}"

            self._activate(b, units, screen.window)
            osi.drag(units.to_os(start), units.to_os(release))

            tab = self.wait(
                lambda: find_tab_by_session(self.driver, b_session),
                what=f"session {b_session} in the main window",
            )
            self.wait_for_terminal_text(self.driver, tab["id"], marker)
            self.wait(
                lambda: label not in self.driver.windows(), what=f"the emptied window {label!r}"
            )
            assert self.driver.windows() == ["main"]
            assert [w["label"] for w in self.driver.list_windows()] == ["main"]
            assert len(window_tabs(self.driver)) == 2
        finally:
            self._close_other_windows()
            # Give the main window the OS focus back, as a user's click would.
            self.os_activate()
