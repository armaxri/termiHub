"""Kill the app's renderer: the app logs it, the guard counts it, the window recovers (#6374).

#6373 made the app notice a dead web content process on every platform (a
WebView2 renderer on Windows, a WebKitGTK web process on Linux, a WKWebView
WebContent process on macOS): it logs ``renderer-process-gone kind=<kind>
window=<label>`` and reloads the page. This grade proves that path live:

1. a terminal works before the kill;
2. the app's renderer, found from the app's own PID (never by name across the
   system, see :mod:`termihub_harness.renderer_kill`), is killed hard;
3. the app log carries the marker line for the main window, with the
   platform's kind;
4. the page reloads and its bridge reconnects on a new socket, a new renderer
   runs, and a new terminal works.

The crash is caused on purpose, so the test declares it with
``expected_crash``: the crash guard excuses exactly one ``renderer-gone``
record of this kind in a passing attempt, still fails the run on any other
crash, and fails it too when the declared crash did not happen (#6374).

Integration lane only (all three OSes, nightly); it never runs per PR.
"""

from __future__ import annotations

import re
import sys

import pytest

from termihub_harness import SystemTest, TabsUi, TerminalUi
from termihub_harness.crash_evidence import RENDERER_GONE_MARKER, renderer_gone_lines
from termihub_harness.renderer_kill import EXPECTED_KIND, kill, live_renderer_pids

pytestmark = pytest.mark.integration

NEW_TERMINAL = "terminal-view-new-terminal"

#: The renderer-gone kind this platform's app logs for a killed renderer.
KIND = EXPECTED_KIND.get(sys.platform, "unsupported-platform")

#: The marker line the app writes for the main window (#6373).
MAIN_GONE = rf"{re.escape(RENDERER_GONE_MARKER)} kind={re.escape(KIND)} window=main(\s|$)"

#: Budget for the page to reload and its bridge to reconnect.
RELOAD_TIMEOUT = 90.0


class TestRendererRecovery(TerminalUi, TabsUi, SystemTest):
    """A killed renderer is logged, counted and recovered from (all OSes)."""

    def _echo(self, word: str) -> None:
        self.close_all_tabs()
        self.driver.click(NEW_TERMINAL)
        self.wait(lambda: self.tab_count() >= 1, what="a new terminal tab")
        tab_id = self.wait(
            lambda: (self.active_tab() or {}).get("id"), what="the new terminal tab to be active"
        )
        self.wait(lambda: self.driver.read_terminal(tab_id).strip(), what="a shell prompt")
        # Split the word so the typed line itself never contains the needle.
        half = len(word) // 2
        self.run_command(f"echo {word[:half]}''{word[half:]}")
        self.wait_for_output(word, tab_id=tab_id)

    @pytest.mark.expected_crash(
        "renderer-gone",
        detail=MAIN_GONE,
        count=1,
        reason="the test kills the app's renderer on purpose (#6374)",
    )
    def test_killed_renderer_is_logged_and_the_window_recovers(self):
        if sys.platform not in EXPECTED_KIND:
            pytest.fail(f"no renderer rule for {sys.platform}")
        app_pid = self.app.pid
        assert app_pid is not None, "the suite app has no PID"
        self._echo("BEFOREKILL6374")

        renderers = self.wait(
            lambda: live_renderer_pids(app_pid), what="the app's own renderer process"
        )
        dead_driver = self.driver
        killed = kill(renderers)
        assert killed, f"none of the app's renderers {renderers} could be killed"
        print(f"\n[renderer-kill] app pid {app_pid}: killed renderer(s) {killed}")

        # 1. The app noticed and logged it for the main window.
        lines = self.wait(
            lambda: [
                line
                for line in renderer_gone_lines(self.app.read_log())
                if re.search(MAIN_GONE, line)
            ],
            timeout=30.0,
            what=f"the app's {RENDERER_GONE_MARKER} line (kind={KIND})",
        )
        assert len(lines) == 1, f"one renderer-gone line expected for main, got {lines}"
        assert self.app.is_running(), "the app itself ended with its renderer"

        # 2. The page reloaded and reconnected on a new socket.
        self.wait(lambda: not dead_driver.is_connected, what="the dead page's socket to close")
        replacement = self.wait(
            dead_driver.live_replacement,
            timeout=RELOAD_TIMEOUT,
            what="the reloaded main window to reconnect to the bridge",
        )
        type(self).driver = replacement
        self._projection_region_subs = {}

        # 3. A new renderer runs, and the app is usable again.
        self.wait(
            lambda: [pid for pid in live_renderer_pids(app_pid) if pid not in killed],
            what="a new renderer process for the reloaded page",
        )
        self.wait(lambda: self.driver.exists(NEW_TERMINAL), what="the reloaded page's UI")
        self._echo("AFTERKILL6374")
        assert self.app.is_running()
