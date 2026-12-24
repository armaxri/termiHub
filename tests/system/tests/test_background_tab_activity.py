"""A background tab's new output and terminal bell in the real app (#8360).

A bell in the shown tab flashes that terminal instead (#8495): its element
counts each flash in ``data-bell-flashes``, so the check does not depend on
catching the one-second flash itself.

A tab that is not shown used to give no sign that its shell printed output or
rang the bell (BEL). Its tab now carries a calm dot for output and a ringing
bell for a bell, and showing the tab clears the mark; the shown tab never
carries one. The vitest suites (``tabActivity.test.ts``,
``Terminal.background-activity.test.tsx``) pin the tracker against a mocked
xterm; this suite drives real local shells, so xterm's own bell event and the
real output path are what mark the tab.
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import SystemTest, TabsUi, TerminalUi
from termihub_harness.shell import ShellCommands

pytestmark = [pytest.mark.integration, pytest.mark.category("tab_management")]

WINDOWS = sys.platform.startswith("win")
#: How long the shell waits before it prints: past the terminal's start-up
#: window, in which its output is not yet news.
DELAY_S = 2


def delayed(command: str) -> str:
    """``command`` after a short sleep, in the host shell's dialect."""
    sleep = f"Start-Sleep -Seconds {DELAY_S}" if WINDOWS else f"sleep {DELAY_S}"
    return f"{sleep}; {command}"


def ring_bell() -> str:
    """A command that writes BEL to the terminal."""
    return "Write-Host -NoNewline ([char]7)" if WINDOWS else "printf '\\a'"


class TestBackgroundTabActivity(TerminalUi, TabsUi, SystemTest):
    def reset_before_rerun(self) -> None:
        self.reset_tabs()

    def _two_terminals(self) -> tuple[str, str]:
        """Open two terminals; return (background id, shown id)."""
        self.reset_tabs()
        self.ensure_terminal()
        first = (self.active_tab() or {}).get("id")
        assert first, "expected the first terminal to be active"
        self.open_new_terminal()
        self.wait(
            lambda: (self.active_tab() or {}).get("id") not in (None, first),
            what="the second terminal to become active",
        )
        second = self.active_tab()["id"]
        self.wait(self._active_terminal_ready, what="the second terminal's prompt")
        return first, second

    def _activity(self, tab_id: str) -> str | None:
        if not self.driver.exists(f"tab-activity-{tab_id}"):
            return None
        return self.driver.get_attribute(f"tab-activity-{tab_id}", "data-activity")

    def test_a_bell_marks_the_background_tab_until_it_is_shown(self):
        background, _shown = self._two_terminals()
        assert self._activity(background) is None
        self.driver.terminal_input(delayed(ring_bell()), tab_id=background)
        self.wait(
            lambda: self._activity(background) == "bell",
            what="the background tab's bell mark",
        )
        self.switch_to_tab(background)
        self.wait(
            lambda: self._activity(background) is None,
            what="the bell mark to clear once the tab is shown",
        )

    def test_output_marks_the_background_tab(self):
        background, _shown = self._two_terminals()
        marker = "BGOUTPUTMARK"
        self.driver.terminal_input(
            delayed(ShellCommands.for_host().echo_marker(marker)), tab_id=background
        )
        self.wait_for_output(marker, tab_id=background)
        self.wait(
            lambda: self._activity(background) == "output",
            what="the background tab's output mark",
        )

    def test_the_shown_tab_is_never_marked(self):
        _background, shown = self._two_terminals()
        marker = "SHOWNBELLMARK"
        self.driver.terminal_input(
            ShellCommands.for_host().then_echo_marker(delayed(ring_bell()), marker),
            tab_id=shown,
        )
        self.wait_for_output(marker, tab_id=shown)
        assert self._activity(shown) is None

    def _bell_flashes(self, tab_id: str) -> int:
        value = self.driver.get_attribute(
            f"terminal-renderer-{tab_id}", "data-bell-flashes"
        )
        return int(value) if value else 0

    def test_a_bell_flashes_the_shown_terminal(self):
        _background, shown = self._two_terminals()
        assert self._bell_flashes(shown) == 0
        self.driver.terminal_input(delayed(ring_bell()), tab_id=shown)
        self.wait(
            lambda: self._bell_flashes(shown) >= 1,
            what="the shown terminal's visual bell",
        )
        assert self._activity(shown) is None
