"""The way out of a focused terminal, in the real app (#8497, #8513).

A focused terminal keeps Tab, Escape, the arrows and bare F6 for its program,
so the only keyboard way out is the "also from terminal" region keys (Cmd+F6
or Cmd+Esc on macOS, Ctrl+F6 elsewhere). Two things say so, on macOS naming
Cmd+Esc, which needs no fn on a Mac keyboard (#9439):

- the terminal's hidden input is described (``aria-describedby``) by a sentence
  naming both keys, read from the effective binding, so a rebound key is the
  one named;
- the first time in a session that a terminal takes focus from the keyboard, a
  chip (``terminal-leave-hint``) names the key until the terminal loses focus.
  It never comes back in that session.

The vitest suites (``terminalLeaveKeys.test.ts``, ``TerminalLeaveHint.test.tsx``,
``Terminal.screenreader.test.tsx``) pin the wiring against jsdom; this suite
reads the description off the real xterm input through ``inspect_terminal``
and reaches the terminal by real region cycling (F6), so the app's own
input-modality tracker and focus path decide whether the chip shows.

The suite's app is fresh, so the chip test runs first: it needs a session in
which no terminal took keyboard focus yet.
"""

from __future__ import annotations

import sys
import time
from typing import Any, Optional

import pytest

from termihub_harness import SettingsUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.product_run.keyboard_shortcuts import CHORD_WINDOW_S

pytestmark = [pytest.mark.integration, pytest.mark.category("terminal")]

MAC = sys.platform == "darwin"
NEXT_ACTION = "focus-next-region-anywhere"
HINT = "terminal-leave-hint"
#: The chip leaves by itself after this long (``TERMINAL_LEAVE_HINT_MS``).
HINT_LIFETIME_S = 8.0
#: The key the chip and the description name. On macOS F-keys take fn on a
#: Mac keyboard, so they name the fn-free alternates Cmd+Esc / Shift+Cmd+Esc
#: (#9439), in Apple's modifier order (#9144); elsewhere Ctrl+F6 / Ctrl+Shift+F6.
LEAVE_NEXT = "Cmd+Esc" if MAC else "Ctrl+F6"
LEAVE_PREV = "Shift+Cmd+Esc" if MAC else "Ctrl+Shift+F6"
#: The rebinding the description must pick up; terminal-safe (has modifiers).
REBOUND_KEY = ("j", {"ctrl": True, "alt": True})
#: The chord this test records (unbound), as macOS names Alt (#9144).
REBOUND_LABEL = "Ctrl+Option+J" if MAC else "Ctrl+Alt+J"
#: Bare F6 presses allowed to cycle from the activity bar into the terminal.
MAX_REGION_STEPS = 8


def default_description() -> str:
    return f"Press {LEAVE_NEXT} to move to the next area, {LEAVE_PREV} to go back."


class TestTerminalLeaveKeys(SettingsUi, TerminalUi, TabsUi, SystemTest):
    # ── helpers ─────────────────────────────────────────────────────────────
    def _terminal_tab(self) -> str:
        """Make sure a terminal is open and shown; return its tab id."""
        self.ensure_terminal()
        return self.switch_to_terminal_tab()["id"]

    def _input(self, tab_id: str) -> dict[str, Any]:
        """The terminal input's description and focus (``inspect_terminal``)."""
        return self.driver.inspect_terminal(tab_id).get("input") or {}

    def _focused(self, tab_id: str) -> bool:
        return bool(self._input(tab_id).get("focused"))

    def _cycle_into_terminal(self, tab_id: str) -> None:
        """Reach the terminal from the keyboard: F6 from the activity bar on.

        Each press is a real keydown on the focused element, so the app records
        keyboard input before the region cycle focuses the terminal.
        """
        self.driver.press_key("F6", "activity-bar-settings")
        for _ in range(MAX_REGION_STEPS):
            if self._focused(tab_id):
                return
            self.driver.press_key("F6")
        assert self._focused(tab_id), (
            f"F6 region cycling never focused the terminal input of {tab_id} "
            f"(last read: {self._input(tab_id)!r})"
        )

    def _press_leave_key(self) -> None:
        """Press the default "next region (also from terminal)" key.

        The primary Cmd+F6 / Ctrl+F6; on macOS the chip names its Cmd+Esc
        alternate, which does the same (#9439).
        """
        self.driver.press_key("F6", meta=MAC, ctrl=not MAC)

    def _hint_text(self) -> Optional[str]:
        return self.driver.get_text(HINT).strip() if self.driver.exists(HINT) else None

    # ── tests ───────────────────────────────────────────────────────────────
    # The chip shows once per app session, so a rerun in the same app can
    # never show it again: a retry would fail for the wrong reason.
    @pytest.mark.flaky(reruns=0)
    def test_the_chip_shows_once_on_keyboard_focus_and_leaves_on_blur(self):
        tab = self._terminal_tab()
        assert self._hint_text() is None, "the chip showed before any keyboard focus"

        self._cycle_into_terminal(tab)
        text = self.wait(
            self._hint_text, timeout=HINT_LIFETIME_S / 2, what="the first-focus chip"
        )
        shown_at = time.monotonic()
        assert text == f"{LEAVE_NEXT} leaves the terminal"

        # Leaving the terminal (with the key the chip names) takes it down at
        # once, well before its own timer would.
        self._press_leave_key()
        self.wait(
            lambda: not self._focused(tab) and self._hint_text() is None,
            timeout=HINT_LIFETIME_S / 2,
            what="the terminal to lose focus and the chip to go",
        )
        assert time.monotonic() - shown_at < HINT_LIFETIME_S, (
            "the chip outlived the blur until its own timer"
        )

        # Back into the terminal from the keyboard: no second chip.
        self._cycle_into_terminal(tab)
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            assert self._hint_text() is None, "the chip came back in the same session"
            time.sleep(0.25)

    def test_the_input_is_described_by_the_platform_leave_keys(self):
        tab = self._terminal_tab()
        description_id = f"terminal-leave-keys-{tab}"
        read = self.wait(
            lambda: (lambda i: i if i.get("description") else None)(self._input(tab)),
            what="the terminal input's description",
        )
        assert read["describedBy"] == description_id
        assert read["description"] == default_description()
        # The described element is the terminal's own hidden sentence.
        assert self.driver.get_attribute(description_id, "id") == description_id
        assert self.driver.get_text(description_id) == default_description()

    def test_a_rebound_key_is_the_one_named(self):
        tab = self._terminal_tab()
        self.open_settings_category("keyboard")
        keys = f"keybinding-keys-{NEXT_ACTION}"
        self.wait(lambda: self.driver.exists(keys), what="the leave-key row")
        key, mods = REBOUND_KEY
        try:
            self.driver.click(f"keybinding-change-{NEXT_ACTION}")
            time.sleep(0.2)
            self.driver.press_key(key, f"keybinding-binding-{NEXT_ACTION}", **mods)
            time.sleep(CHORD_WINDOW_S)
            self.wait(
                lambda: self.driver.get_text(keys).strip() == REBOUND_LABEL,
                what=f"the leave key to read {REBOUND_LABEL}",
            )

            # Back to the terminal: the description names the new key.
            self.switch_to_tab(tab)
            self.driver.terminal_key("Shift", tab_id=tab)
            expected = f"Press {REBOUND_LABEL} to move to the next area, {LEAVE_PREV} to go back."
            self.wait(
                lambda: self._input(tab).get("description") == expected,
                what="the description to name the rebound key",
            )
        finally:
            self._reset_leave_key()

    def _reset_leave_key(self) -> None:
        """Put the leave key back to its default (best effort)."""
        reset = f"keybinding-reset-{NEXT_ACTION}"
        try:
            if not self.driver.exists(reset):
                self.open_settings_category("keyboard")
            if self.driver.exists(reset):
                self.driver.click(reset)
        except Exception:  # noqa: BLE001 - cleanup must not mask the failure
            pass
