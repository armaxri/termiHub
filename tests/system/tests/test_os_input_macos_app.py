"""Automated OS-input grades: macOS Dock and quit paths, by PID (#4935).

Each of these used to need an operator at the Dock or the keyboard. They are
driven here with OS events aimed at the test instance's **PID** — never at
"termiHub" by name, because the maintainer runs an installed termiHub beside
it: Cmd+Q is a ``CGEventPostToPid`` key event, the Dock icon click is the
reopen Apple event (``aevt/rapp``), the Dock's Quit and AppleScript ``quit``
are the quit Apple event (``aevt/quit``), and Log Out is that quit carrying
``kAEQuitReason = kAELogOut`` — all addressed with ``typeKernelProcessID``.

Retires MT-WIN-01..04 (macOS only).
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import (
    ConnectionsUi,
    EditorUi,
    FilesUi,
    OsInputUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    WindowsUi,
    unique_name,
)
from termihub_harness.bridge import Driver
from termihub_harness.ui.terminal import NEW_TERMINAL
from termihub_harness.ui.windows import (
    CLOSE_DIALOG,
    CLOSE_DIALOG_CANCEL,
    CLOSE_DIALOG_END,
    QUIT_DIALOG_WINDOWS,
    window_tabs,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        sys.platform != "darwin", reason="the Dock, Cmd+Q and quit Apple events are macOS features"
    ),
]

QUIT_TIMEOUT = 30.0


def _window_name(label: str) -> str:
    """A window's heading in the quit dialog, as ``windowDisplayName`` names it."""
    if label == "main":
        return "Main window"
    return f"Window {label.removeprefix('win-')}" if label.startswith("win-") else label


def _lists_windows(driver: Driver, names: list[str]) -> bool:
    """Whether ``driver``'s window shows the quit dialog grouping every window in ``names``."""
    if not driver.exists(CLOSE_DIALOG) or not driver.exists(QUIT_DIALOG_WINDOWS):
        return False
    listed = driver.get_text(QUIT_DIALOG_WINDOWS)
    return all(name in listed for name in names)


class TestOsMacAppLifecycle(
    OsInputUi, TerminalUi, TabsUi, ConnectionsUi, SidebarUi, FilesUi, EditorUi, WindowsUi, SystemTest
):
    """Dock reopen, Cmd+Q and Apple-event quits against the test instance."""

    def _fresh(self) -> None:
        """One window, app running: relaunch if an earlier test left more behind."""
        if not self.app.is_running() or len(self.driver.windows()) != 1:
            self.restart_app()

    def _shell_and_unsaved_editor(self) -> None:
        """A live shell plus an editor with an unsaved change: a quit must ask."""
        self._fresh()
        self.close_all_tabs()
        self.ensure_terminal()
        self.open_file_browser()
        name = f"{unique_name('unsaved')}.txt"
        self.create_file_via_browser(name)
        self.open_file_in_editor(name)
        self.dirty_editor()

    def _quit_dialog(self) -> None:
        self.wait(lambda: self.driver.exists(CLOSE_DIALOG), what="the 'Quit termiHub?' dialog")

    def _wait_quit(self) -> None:
        self.wait(lambda: not self.app.is_running(), timeout=QUIT_TIMEOUT, what="the app to quit")

    def _send(self, event_id: str, **kwargs) -> None:
        osi = self.os_input()
        osi.send_apple_event(self.app.pid, "aevt", event_id, **kwargs)  # type: ignore[attr-defined]

    def test_last_window_close_keeps_app_and_dock_reopen_recreates_window(self):
        """MT-WIN-01: closing each window closes only that one; after the last the
        app keeps running (Dock dot); the Dock icon click (reopen) recreates a
        window."""
        self.os_input()
        self._fresh()
        self.close_all_tabs()
        second = self.open_new_window()
        second.close_window()
        second.wait_until_closed()
        assert self.app.is_running()
        self.driver.close_window()
        self.driver.wait_until_closed()
        assert self.app.is_running(), "closing the last window quit the app"
        self._send("rapp")
        self.bridge.wait_for_window(what="the window the Dock reopen created")
        assert self.app.is_running()
        self.restart_app()

    def test_cmd_q_quits_with_several_windows(self):
        """MT-WIN-02: Cmd+Q with a live shell in two windows asks once (#9150):
        one dialog, in the window that leads the quit, lists both windows;
        'Quit & end sessions' there closes every window and the app exits."""
        osi = self.os_input()
        self._fresh()
        self.close_all_tabs()
        self.ensure_terminal()
        second = self.open_new_window()
        second.click(NEW_TERMINAL)
        # Wait for the shell's *session*, not just its tab (#5106): a quit asks a
        # window about the sessions it holds, and the tab exists before its
        # backend session does. Cmd+Q in that gap rightly finds nothing to lose
        # in window B, so the dialog would not list B.
        tab = self.wait(
            lambda: next((t for t in window_tabs(second) if t.get("sessionId")), None),
            what="window B's live shell",
        )
        self.wait(lambda: second.read_terminal(tab["id"]).strip(), what="window B's prompt")
        windows = (self.driver, second)
        names = [_window_name(driver.window_label) for driver in windows]
        osi.key("cmd+q")
        # One decision for the whole app (#9150): the window that leads the quit
        # (the focused one) shows the only dialog, with each window's losses
        # under that window's heading. The other window sends its losses there
        # and shows none of its own. A second dialog never comes: the one Quit
        # agrees for every window it lists, and the app exits (#9628).
        lead = self.wait(
            lambda: next((d for d in windows if _lists_windows(d, names)), None),
            what="the one quit dialog, listing both windows",
        )
        other = second if lead is self.driver else self.driver
        assert not other.exists(CLOSE_DIALOG), "the quit asked in a second window too"
        # The confirm quits the app, which may close the socket before the
        # click's reply is sent.
        lead.click_ending_app(CLOSE_DIALOG_END)
        self._wait_quit()
        self.restart_app()
        self.ensure_terminal()

    def test_cmd_q_with_live_shell_asks_first(self):
        """MT-WIN-03: Cmd+Q lists the shell and the unsaved editor; a second Cmd+Q
        while the dialog is open does nothing; Cancel keeps the app; confirming
        quits; with every window closed Cmd+Q quits at once without a dialog."""
        osi = self.os_input()
        self._shell_and_unsaved_editor()
        osi.key("cmd+q")
        self._quit_dialog()
        osi.key("cmd+q")
        assert self.app.is_running()
        self._quit_dialog()
        self.driver.click(CLOSE_DIALOG_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_DIALOG), what="the dialog to close")
        assert self.app.is_running() and self.tab_count() == 2

        osi.key("cmd+q")
        self._quit_dialog()
        self.driver.click_ending_app(CLOSE_DIALOG_END)
        self._wait_quit()

        self.restart_app()
        self.close_all_tabs()
        self.driver.close_window()
        self.driver.wait_until_closed()
        assert self.app.is_running()
        self.os_input().key("cmd+q")
        self._wait_quit()
        self.restart_app()

    def test_dock_quit_applescript_quit_and_logout(self):
        """MT-WIN-04: the Dock's Quit and AppleScript ``quit`` (the quit Apple
        event) raise the same dialog — Cancel keeps the app, confirming quits —
        while the Log Out quit (``kAEQuitReason`` = log out) terminates at once
        without waiting on a dialog."""
        self._shell_and_unsaved_editor()
        self._send("quit")
        self._quit_dialog()
        self.driver.click(CLOSE_DIALOG_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_DIALOG), what="the dialog to close")
        assert self.app.is_running()

        self._send("quit")
        self._quit_dialog()
        self.driver.click_ending_app(CLOSE_DIALOG_END)
        self._wait_quit()

        self.restart_app()
        self._shell_and_unsaved_editor()
        self._send("quit", quit_reason="logo")
        self._wait_quit()
        self.restart_app()
