"""Binding a key to a command palette command, in the real app (#9529, feature #9478).

#9478 registers the palette's app commands (New connection…, the views, the
network tools, …) and its pickers (Browse files on…, …) as key bindings with no
default key. Settings ▸ Keyboard lists them as "Not set"; a bound key runs the
command from anywhere, a picker's key opens the palette on that picker, and the
command's palette row shows the bound key.

The vitest suites (``commands.bindable.test.ts``,
``KeyboardSettings.paletteCommands.test.tsx``,
``useKeyboardShortcuts.dispatch.test.ts``) pin the registry, the Settings rows
and the dispatch against jsdom. This suite records the keys through the real
Settings ▸ Keyboard recorder, presses them through the bridge and reads what the
real app opened.

The chords are Ctrl+Alt+<letter>: no default binding uses Ctrl+Alt with a
letter, no terminal program needs them (the recorder accepts them for global
commands), and the bridge dispatches them to the webview, so no OS shortcut
takes them on macOS, Linux or Windows.
"""

from __future__ import annotations

import sys
import time

import pytest

from termihub_harness import ConnectionsUi, SettingsUi, SystemTest, TabsUi
from termihub_harness.product_run.keyboard_shortcuts import CHORD_WINDOW_S

pytestmark = [pytest.mark.integration, pytest.mark.category("settings")]

NEW_CONNECTION = "new-connection"
BROWSE_FILES_ON = "browse-files-on"
#: The keys the test records: (key, modifiers). Neither is bound by default.
KEYS = {
    NEW_CONNECTION: ("j", {"ctrl": True, "alt": True}),
    BROWSE_FILES_ON: ("k", {"ctrl": True, "alt": True}),
}
#: How the app names the Alt key: "Option" on macOS (#9144,
#: ``altKeyDisplayName`` in ``keybindings.ts``), "Alt" elsewhere.
ALT = "Option" if sys.platform == "darwin" else "Alt"
#: What Settings ▸ Keyboard and the palette name the recorded keys.
LABELS = {NEW_CONNECTION: f"Ctrl+{ALT}+J", BROWSE_FILES_ON: f"Ctrl+{ALT}+K"}
#: The search that finds each row in Settings ▸ Keyboard.
SEARCHES = {NEW_CONNECTION: "New connection", BROWSE_FILES_ON: "Browse files on"}

SEARCH = "keyboard-settings-search"
PALETTE_INPUT = "command-palette-input"
PICKER = "command-palette-picker"
NEW_CONNECTION_ROW = f"command-palette-item-command:{NEW_CONNECTION}"
#: A neutral, always-present control to press the bound keys on.
PRESS_TARGET = "activity-bar-settings"
#: Escapes allowed to back out of a picker and close the palette.
MAX_ESCAPES = 3


class TestPaletteCommandKeys(SettingsUi, ConnectionsUi, TabsUi, SystemTest):
    def reset_before_rerun(self) -> None:
        self._close_palette()
        self.dismiss_modals()
        self._reset_bindings()
        self.reset_tabs()

    # ── Settings ▸ Keyboard ─────────────────────────────────────────────────
    def _keys_text(self, action: str) -> str:
        return self.driver.get_text(f"keybinding-keys-{action}").strip()

    def _show_row(self, action: str) -> None:
        """Open Settings ▸ Keyboard and search for ``action``'s row."""
        self.open_settings_category("keyboard")
        self.wait(lambda: self.driver.exists(SEARCH), what="the keyboard shortcuts search")
        self.driver.type(SEARCH, SEARCHES[action])
        self.wait(
            lambda: self.driver.exists(f"keybinding-keys-{action}"),
            what=f"the {action} row",
        )

    def _bind(self, action: str) -> None:
        """Record ``action``'s key through the row's recorder, as a user does."""
        self._show_row(action)
        assert self._keys_text(action) == "Not set", (
            f"{action} must ship without a key, read {self._keys_text(action)!r}"
        )
        key, mods = KEYS[action]
        self.driver.click(f"keybinding-change-{action}")
        time.sleep(0.2)
        self.driver.press_key(key, f"keybinding-binding-{action}", **mods)
        time.sleep(CHORD_WINDOW_S)
        self.wait(
            lambda: self._keys_text(action) == LABELS[action],
            what=f"{action} to read {LABELS[action]}",
        )

    def _reset_bindings(self) -> None:
        """Put both actions back to "Not set" (best effort)."""
        try:
            self.open_settings_category("keyboard")
            if self.driver.exists(SEARCH):
                self.driver.type(SEARCH, "")
            for action in KEYS:
                reset = f"keybinding-reset-{action}"
                if self.driver.exists(reset):
                    self.driver.click(reset)
                    time.sleep(0.2)
        except Exception:  # noqa: BLE001 - cleanup must not mask the failure
            pass

    # ── pressing and the palette ────────────────────────────────────────────
    def _press(self, action: str) -> None:
        key, mods = KEYS[action]
        self.driver.press_key(key, PRESS_TARGET, **mods)

    def _close_palette(self) -> None:
        """Back out of a picker and close the palette, if it is open."""
        for _ in range(MAX_ESCAPES):
            if not self.driver.exists(PALETTE_INPUT):
                return
            self.driver.press_key("Escape", PALETTE_INPUT)
            time.sleep(0.2)

    def _open_palette(self, query: str) -> None:
        mac = sys.platform == "darwin"
        self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, query)

    def _editor_open(self) -> bool:
        # The agent editor shares the name field: only the connection editor has
        # the type select.
        return self.driver.exists(self.EDITOR_NAME) and self.driver.exists(self.EDITOR_TYPE)

    # ── the tests ───────────────────────────────────────────────────────────
    def test_a_key_bound_to_new_connection_opens_the_editor(self):
        self.reset_tabs()
        try:
            self._bind(NEW_CONNECTION)
            assert not self._editor_open(), "a connection editor was open before the key"

            self._press(NEW_CONNECTION)
            self.wait(self._editor_open, what="the key to open the connection editor")
            self.delay4user(2, reason="the bound key opened the connection editor")
            self.driver.click(self.EDITOR_CANCEL)
            self.wait(lambda: not self._editor_open(), what="the connection editor to close")

            # The palette's New connection… row names the bound key.
            self._open_palette(SEARCHES[NEW_CONNECTION])
            self.wait(
                lambda: self.driver.exists(NEW_CONNECTION_ROW),
                what="the New connection… palette row",
            )
            row = self.driver.get_text(NEW_CONNECTION_ROW)
            assert LABELS[NEW_CONNECTION] in row, (
                f"the New connection… row must show {LABELS[NEW_CONNECTION]}, read {row!r}"
            )
            self._close_palette()
        finally:
            self._close_palette()
            self._reset_bindings()
            self.reset_tabs()

    def test_a_key_bound_to_a_picker_opens_the_palette_on_it(self):
        self.reset_tabs()
        try:
            self._bind(BROWSE_FILES_ON)
            assert not self.driver.exists(PALETTE_INPUT), "the palette was open before the key"

            self._press(BROWSE_FILES_ON)
            self.wait(
                lambda: self.driver.exists(PALETTE_INPUT) and self.driver.exists(PICKER),
                what="the key to open the palette on a picker",
            )
            title = self.driver.get_text(PICKER)
            assert "Browse files on" in title, (
                f"the palette must open on Browse files on…, read {title!r}"
            )
            self.delay4user(2, reason="the bound key opened the Browse files on… picker")
            self._close_palette()
            self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")
        finally:
            self._close_palette()
            self._reset_bindings()
            self.reset_tabs()
