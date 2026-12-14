"""Product run: a real Finder file drag onto a split pane on the Retina display (#5093).

Hand-triggered only (``scripts/internal/product-run.sh --real-pointer``;
deselected without ``--product-run``). Needs a scale-2 (Retina) display; the
hosted macOS runners have none, so it runs on the maintainer's Mac.

``test_product_run_second_display.py`` synthesises Tauri's drag-drop events,
which skips AppKit's own point conversion of a real OS drag. This step drags
for real: a scratch file shown in a real Finder window (``open -R``) is pressed
and dragged with CGEvents at the HID tap (mouse down, dragged, up) and released
just right of the divider of a two-pane split, with the test window on the
Retina display. Through the test bridge it asserts that only the right pane's
drop overlay showed while hovering and that the quoted path landed only at the
right pane's prompt.

Not tested (never failed) when the harness lacks the Accessibility permission
(the reason names the app to allow), when the run is not allowed global input
(``--real-pointer``), when another termiHub is running (the installed app
included; the OS-input safety contract, ``termihub_harness/os_input/base.py``)
or when no Retina display is connected. Finder is addressed by its PID only;
the installed termiHub is never named or touched.
"""

from __future__ import annotations

import sys
import time
import uuid
from pathlib import Path

import pytest

from termihub_harness import LayoutUi, OsInputUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.os_input import (
    ScreenMapper,
    global_injection_allowed,
    shared_session_reason,
)
from termihub_harness.os_input.xdnd import native_drag
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.finder_drop import (
    FINDER_SIZE,
    FinderReveal,
    accessibility_blocker,
    app_width_for,
    display_containing,
    display_frames,
    activation_point,
    environment_reason,
    press_point,
    quote_path,
    retina_monitor,
    slot_beside,
)
from termihub_harness.product_run.second_display import on_monitor_problems, placement_on
from termihub_harness.ui.terminal import NEW_TERMINAL
from termihub_harness.ui.windows import window_tabs
from termihub_harness.window_capture import CaptureUnavailable, capture_window, save_png
from termihub_harness.window_layout import WindowGeometry

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform != "darwin", reason="a Finder drag on a Retina display"),
]

STEP = "display.finder-drop.retina"
SPLIT_H = "terminal-view-split-horizontal"
#: Just right of the divider: 3 % into the right pane.
NEAR_DIVIDER = 0.03
#: How long the drag hovers over the drop point before it is released.
HOVER = 2.5
#: How long a harness-owned app must stay active before the drag starts.
ACTIVE_SETTLE = 1.0
QUIET = 1.5


def _overlay(panel_id: str) -> str:
    return f"panel-file-drag-overlay-{panel_id}"


def _squash(text: str) -> str:
    return "".join(text.split())


class TestProductRunFinderDrop(ProductRunUi, OsInputUi, LayoutUi, TerminalUi, TabsUi, SystemTest):
    phase = "Retina Finder drop"
    state: dict = {}

    def _geometry(self) -> WindowGeometry:
        return WindowGeometry.from_bridge(self.driver.window_geometry())

    # ── preconditions: each one missing is "not tested", never a failure ──────
    def _preconditions(self) -> None:
        monitors = self._geometry().monitors
        self.evidence(f"monitors: {[(m.scale, str(m.work_area)) for m in monitors]}")
        retina = retina_monitor(monitors)
        if retina is None:
            raise pytest.skip.Exception("not tested: no Retina (scale 2) display is connected")
        self.state["retina"] = retina
        reason = accessibility_blocker()
        if reason is not None:
            raise pytest.skip.Exception(reason)
        if not global_injection_allowed():
            raise pytest.skip.Exception(
                "not tested: the drag moves the real pointer; run product-run.sh with "
                "--real-pointer (TERMIHUB_OS_INPUT_GLOBAL=1)"
            )
        shared = shared_session_reason()
        if shared is not None:
            raise pytest.skip.Exception(f"not tested: {shared}")

    def _split_shells(self) -> None:
        self.close_all_tabs()
        self.ensure_terminal()
        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="two panes")
        self.driver.click(NEW_TERMINAL)
        first = self.wait(lambda: (window_tabs(self.driver) or [None])[0], what="the first tab")
        first_panel = self.panel_of_tab(first["id"])
        second = self.wait(
            lambda: next(
                (t for t in window_tabs(self.driver) if self.panel_of_tab(t["id"]) != first_panel),
                None,
            ),
            what="a shell in the second pane",
        )
        for tab in (first, second):
            self.wait(lambda t=tab: self.driver.read_terminal(t["id"]).strip(), what="a prompt")

        def left_edge(tab: dict) -> float:
            return self.driver.os_input_probe(f"terminal-renderer-{tab['id']}")["rect"]["left"]

        left, right = sorted((first, second), key=left_edge)
        assert left_edge(left) < left_edge(right), "the split did not put the panes side by side"
        self.state["panes"] = (left["id"], self.panel_of_tab(left["id"]), right["id"],
                               self.panel_of_tab(right["id"]))

    def _move_onto(self, retina) -> None:
        self.driver.move_window(*placement_on(retina, self._geometry().outer))
        last: list[str] = []

        def arrived() -> bool:
            nonlocal last
            dpr = self.driver.os_input_probe().get("devicePixelRatio")
            last = on_monitor_problems(self._geometry(), retina, float(dpr) if dpr else None)
            return not last

        try:
            self.wait(arrived, timeout=15.0, interval=0.5, what="the window on the Retina display")
        except AssertionError as exc:
            raise AssertionError(f"{exc}: {'; '.join(last)}") from None

    def _onto_retina(self) -> None:
        """Put the window on the Retina display, sized so Finder fits beside it."""
        retina = self.state["retina"]
        self._move_onto(retina)
        win = self.wait(lambda: self.os_input().windows(), what="the test window")[0]
        display = display_containing(display_frames(), win.center)
        if display is not None:
            self.driver.resize_window(
                app_width_for(display, FINDER_SIZE[0]), int(min(620, display[3] - 120))
            )
            time.sleep(0.5)
            self._move_onto(retina)
        geometry = self._geometry()
        dpr = self.driver.os_input_probe().get("devicePixelRatio")
        self.evidence(f"window {geometry.outer} at scale {geometry.scale}, devicePixelRatio {dpr}")

    def _arm_finder(
        self, finder: FinderReveal, left_tab: str
    ) -> tuple[tuple[float, float], ScreenMapper]:
        """Click the left pane, then empty Finder list space; return the press point.

        The left pane keeps the keyboard focus, so a drop that went to the
        focused pane instead of the one under the pointer fails. The click into
        Finder makes it active without selecting the file: a press on a
        selected name starts a rename, and no drag begins. The drag then
        presses on the row's icon (:func:`press_point`).
        """
        osi = self.os_input()
        osi.allow_pid(finder.pid)  # Finder, by PID: the drag source the step opened
        screen = self.os_activate()
        win = screen.window
        display = display_containing(display_frames(), win.center)
        assert display is not None, f"no display holds the test window {win}"
        x, y = slot_beside(display, (win.x, win.y, win.width, win.height), FINDER_SIZE)
        frame = finder.place(x, y)
        self.evidence(f"Finder window placed at {frame} beside the test window {win}")
        finder.list_view()
        item = finder.wait_item()
        start = press_point(item)
        owner = osi.owner_at(*start)
        if owner != finder.pid:
            raise pytest.skip.Exception(
                f"not tested: the Finder item at {start} lies under another window "
                f"({osi.describe_point(*start) or owner})"
            )
        self.evidence(f"Finder item {item.role} {item.names[0]!r} at {item.frame}")
        self.os_click(f"terminal-renderer-{left_tab}", screen=screen)
        osi.click(*activation_point(item, finder.frame() or frame))
        owned = {osi.pid, finder.pid}
        since: list[float] = []

        def stayed_active() -> bool:
            if osi.frontmost_pid() not in owned:
                since.clear()
                return False
            if not since:
                since.append(time.monotonic())
            return time.monotonic() - since[0] >= ACTIVE_SETTLE

        self.wait(
            stayed_active,
            timeout=5.0 + ACTIVE_SETTLE,
            what=f"Finder or the test window ({sorted(owned)}) to stay active",
        )
        return start, screen

    def _hover_shot(self) -> None:
        """Capture the test window mid-drag (by PID, without activating it)."""
        try:
            path = self.recorder.shot_path(STEP, "hover")
            frame = capture_window(self.app.pid)
            save_png(frame, path)
        except CaptureUnavailable as exc:
            self.evidence(f"no hover capture: {exc}")
            return
        self.recorder.add_screenshot(
            STEP,
            path,
            {"label": "hover", "source": "window", "width": frame.width, "height": frame.height},
        )

    def test_finder_drop_on_retina(self):
        with self.step(
            STEP,
            "A file dragged from Finder just right of the divider lands in the right pane only "
            "(Retina display, real drag)",
            expect="two panes, the right one with the dropped file's quoted path at its prompt, "
            "the left one unchanged",
        ):
            self._preconditions()
            self._split_shells()
            scratch = Path(self.recorder.run_dir) / "finder-drop"
            folder = scratch / f"thub-finder-{uuid.uuid4().hex[:8]}"
            folder.mkdir(parents=True)
            dropped = (folder / "retina finder drop").resolve()
            dropped.write_text("#5093 finder drop\n", encoding="utf-8")
            try:
                self._onto_retina()
                with FinderReveal(dropped) as finder:
                    try:
                        self._drag(finder, dropped)
                    finally:
                        finder.close()
                        for note in finder.notes:
                            self.evidence(note)
            except Exception as exc:  # noqa: BLE001 — classified, else re-raised
                reason = environment_reason(exc)
                if reason is None:
                    raise
                self.evidence(str(exc))
                raise pytest.skip.Exception(reason) from None

    def _drag(self, finder: FinderReveal, dropped: Path) -> None:
        left, left_panel, right, right_panel = self.state["panes"]
        before_left = self.driver.read_terminal(left)
        # The mapper comes from before the Finder click: calibrating again would
        # move the pointer and activate the test window under the armed item.
        start, mapper = self._arm_finder(finder, left)
        target = f"terminal-renderer-{right}"
        release = mapper.point(target, NEAR_DIVIDER, 0.5)
        self.evidence(f"drag from Finder {start} to {release} (3% into the right pane)")
        samples: list[tuple[bool, bool]] = []
        shot: list[bool] = []

        def probe(_index: int) -> None:
            pair = (self.driver.exists(_overlay(left_panel)), self.driver.exists(_overlay(right_panel)))
            samples.append(pair)
            if pair == (False, True) and not shot:
                shot.append(True)
                self._hover_shot()

        native_drag(self.os_input(), start, [release], hover=HOVER, on_hover=probe)
        self.evidence(
            f"overlay samples (left, right): {len(samples)}, right only "
            f"{samples.count((False, True))}, left {sum(1 for s in samples if s[0])}"
        )
        assert (False, True) in samples, f"the right pane never highlighted: {samples[-5:]}"
        assert not any(s[0] for s in samples), "the left pane highlighted under the drag"
        expected = _squash(quote_path(str(dropped)))
        self.wait(lambda: expected in _squash(self.driver.read_terminal(right)),
                  what="the quoted path at the right pane's prompt")
        time.sleep(QUIET)
        assert self.driver.read_terminal(left) == before_left, "the left pane received the drop"
        assert not self.driver.exists(_overlay(left_panel)), "a highlight stayed on the left pane"
        assert not self.driver.exists(_overlay(right_panel)), "a highlight stayed on the right pane"
        self.evidence(f"right pane got {quote_path(str(dropped))}")
        self.shot()
        self.driver.terminal_key("u", right, ctrl=True)  # clear the line
