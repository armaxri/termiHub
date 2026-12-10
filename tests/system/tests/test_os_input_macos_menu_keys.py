"""Automated OS-input grade: the macOS app menu keeps its hands off a captured
remote desktop (#6953).

termiHub keeps Tauri's default macOS menu, so ⌘C, ⌘V, ⌘A, ⌘Z, ⌘X, ⌘H, ⌘M and
the custom ⌘Q are menu key equivalents. A focused remote-desktop canvas sends
⌘ as Ctrl (#6930) and calls ``preventDefault()`` on every key, and WKWebView
offers a ⌘ key to the page before the menu. So each key should reach the
remote as Ctrl+key, and the menu should do nothing. This grade checks that
with real key events (``CGEventPostToPid``, aimed at the test instance's PID
only) against the scripted RDP server (``rdp_test_server``, no container).

For each key it reads three witnesses (:mod:`termihub_harness.menu_keys`):
the OS-input probe (a trusted ⌘key keydown landed on the canvas), the server
(Ctrl down, key down, key up, Ctrl up arrived) and the app (still running, no
quit dialog, its window still on screen, the general pasteboard not written).
The failure message is the per-key table the issue asks to record.

⌘Q is pressed last, only while the canvas holds the keyboard, and only after
:func:`~termihub_harness.menu_keys.quit_target_refusal` confirmed the target
PID runs the harness-built test binary, launched by this pytest process, and
not an installed termiHub. Key events never address an app by name.

Run alone (``-n 1``): the click that focuses the canvas is a global pointer
event, so the harness needs ``TERMIHUB_OS_INPUT_GLOBAL=1`` off CI and the
Accessibility permission for the terminal that runs it.
"""

from __future__ import annotations

import os
import sys
import time
from typing import Optional

import psutil
import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    OsInputUi,
    PasswordPromptUi,
    RdpTestServer,
    RemoteDesktopUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.clipboard import pasteboard_change_count
from termihub_harness.menu_keys import (
    EDIT_KEYS,
    MENU_KEYS,
    QUIT_KEY,
    WINDOW_KEYS,
    KeyResult,
    page_saw_command_key,
    pasteboard_changed,
    quit_target_refusal,
    remote_verdict,
    report,
    verdict,
)
from termihub_harness.orchestrator import app_binary_path
from termihub_harness.ui.windows import CLOSE_DIALOG, CLOSE_DIALOG_CANCEL

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        sys.platform != "darwin", reason="the app menu's key equivalents are a macOS feature"
    ),
]

HOST = "127.0.0.1"
USERNAME = "menu-keys-user"
PASSWORD = "menu-keys-pass"
#: Budget for the session to come up.
SESSION_TIMEOUT = 60.0
#: How long the remote may take to report a chord.
CHORD_TIMEOUT = 10.0
#: How long a menu action (quit dialog, hide, minimize) gets to show itself.
MENU_SETTLE = 2.0
#: ⌘Q gets longer: a quit with a live session asks first, which takes a moment.
QUIT_SETTLE = 4.0
CAPTURE_HINT = "remote-desktop-capture-hint"


class TestMacMenuKeysOnCapturedCanvas(
    OsInputUi,
    RemoteDesktopUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    ConnectionsUi,
    SystemTest,
):
    """MT-RD-6953: ⌘ menu keys reach a captured RDP canvas as Ctrl+key.

    The methods share one app and one session and run in order; ⌘Q is last.
    """

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    # ── Helpers ──────────────────────────────────────────────────────────────
    def _ensure_session(self, server: RdpTestServer) -> None:
        """An active RDP tab against the scripted server (reused when up)."""
        if self.app.is_running() and self.remote_desktop_phase() == "active":
            return
        if not self.app.is_running() or len(self.driver.windows()) != 1:
            self.restart_app()
        self.enable_experimental_features()
        self.close_all_tabs()
        before = len(server.client_infos())
        name = unique_name("rdp-menu-keys")
        self.create_rdp_connection(name, host=HOST, port=server.port, username=USERNAME)
        self.handle_password_prompt(PASSWORD)
        self.wait(lambda: self.find_tab(name), what="the RDP tab to open")
        self.wait(
            lambda: self.remote_desktop_phase() == "active",
            timeout=SESSION_TIMEOUT,
            what="the RDP session to become active",
        )
        server.wait_for_client_infos(before)

    def _capture(self) -> None:
        """Raise the window and click the canvas, so it holds the keyboard."""
        screen = self.os_activate()
        self.os_click(self.CANVAS, screen=screen)
        self.wait(
            lambda: self.driver.exists(CAPTURE_HINT) and self.has_focus(),
            what="the canvas to capture the keyboard",
        )

    def _window_on_screen(self) -> bool:
        return bool(self.os_input().windows())

    def _press_command(self, key: str) -> None:
        """⌘key as a real typist presses it: ⌘ down, key down/up, ⌘ up."""
        osi = self.os_input()
        osi.key_down("cmd")
        try:
            osi.key_down(key)
            osi.key_up(key)
        finally:
            osi.key_up("cmd")

    def _grade(self, server: RdpTestServer, key: str, *, settle: float = MENU_SETTLE) -> KeyResult:
        """Press ⌘``key`` into the captured canvas; what each witness saw."""
        menu_key = MENU_KEYS[key]
        self.reset_input_probe()
        before = len(server.inputs())
        count_before = pasteboard_change_count()
        self._press_command(key)
        deadline = time.monotonic() + CHORD_TIMEOUT
        remote = remote_verdict(server.inputs()[before:], menu_key.scancode)
        while remote != "chord" and time.monotonic() < deadline:
            time.sleep(0.1)
            remote = remote_verdict(server.inputs()[before:], menu_key.scancode)
        time.sleep(settle)
        effects = self._side_effects(count_before)
        page_saw = self.app.is_running() and page_saw_command_key(
            self.trusted_events(kind="keydown"), menu_key.code
        )
        return KeyResult(menu_key, verdict(page_saw, remote), remote, tuple(effects))

    def _side_effects(self, count_before: Optional[int]) -> list[str]:
        """What the app did locally; closes a quit dialog it finds."""
        if not self.app.is_running():
            return ["the app quit"]
        effects = []
        if self.driver.exists(CLOSE_DIALOG):
            effects.append("the quit dialog opened")
            self.driver.click(CLOSE_DIALOG_CANCEL)
        if not self._window_on_screen():
            effects.append("the window left the screen (hidden or minimized)")
        if pasteboard_changed(count_before, pasteboard_change_count()):
            effects.append("the pasteboard was written (local copy)")
        if not self.driver.exists(CAPTURE_HINT):
            effects.append("the canvas lost the keyboard")
        return effects

    def _grade_keys(self, server: RdpTestServer, keys: tuple[str, ...]) -> None:
        results = []
        for key in keys:
            self._ensure_session(server)
            self._capture()
            result = self._grade(server, key)
            results.append(result)
            if not self.app.is_running() or not self._window_on_screen():
                # A hidden/minimized window or a quit app would break the next key.
                self.restart_app()
        table = report(results)
        print(f"\n[menu-keys]\n{table}")
        assert all(r.ok for r in results), f"a menu key acted on the captured canvas:\n{table}"

    def _quit_refusal(self) -> Optional[str]:
        """Why ⌘Q must not be pressed now (see :func:`quit_target_refusal`)."""
        osi = self.os_input()
        pid = osi.pid
        exe = None
        ancestors: list[int] = []
        try:
            process = psutil.Process(pid)
            exe = process.exe()
            ancestors = [p.pid for p in process.parents()]
        except (psutil.Error, ValueError):
            pass
        try:
            expected = str(app_binary_path())
        except FileNotFoundError:
            expected = None
        return quit_target_refusal(
            pid=pid,
            app_pid=self.app.pid,
            exe=exe,
            expected_exe=expected,
            ancestors=ancestors,
            harness_pid=os.getpid(),
        )

    # ── Grades ───────────────────────────────────────────────────────────────
    def test_session_goes_active(self, rdp_test_server: RdpTestServer):
        self.os_input()
        self._ensure_session(rdp_test_server)
        assert self.driver.exists(self.CANVAS)

    def test_edit_menu_keys_reach_the_remote(self, rdp_test_server: RdpTestServer):
        """⌘A/⌘C/⌘X/⌘V/⌘Z go to the remote as Ctrl+key; nothing copies locally."""
        self._grade_keys(rdp_test_server, EDIT_KEYS)

    def test_hide_and_minimize_keys_reach_the_remote(self, rdp_test_server: RdpTestServer):
        """⌘H/⌘M go to the remote as Ctrl+H/M; the window stays on screen."""
        self._grade_keys(rdp_test_server, WINDOW_KEYS)

    def test_cmd_q_reaches_the_remote_and_keeps_the_app(self, rdp_test_server: RdpTestServer):
        """⌘Q goes to the remote as Ctrl+Q; termiHub neither quits nor asks to."""
        self._ensure_session(rdp_test_server)
        self._capture()
        refusal = self._quit_refusal()
        if refusal is not None:
            pytest.fail(f"refusing to press Cmd+Q: {refusal}")
        # The capture check right before the press: with the keyboard elsewhere
        # ⌘Q would rightly quit the test instance, which grades nothing.
        if not (self.driver.exists(CAPTURE_HINT) and self.has_focus()):
            pytest.fail("refusing to press Cmd+Q: the canvas does not hold the keyboard")
        result = self._grade(rdp_test_server, QUIT_KEY, settle=QUIT_SETTLE)
        print(f"\n[menu-keys]\n{result.line()}")
        try:
            assert result.ok, f"Cmd+Q acted on the captured canvas:\n{result.line()}"
        finally:
            if not self.app.is_running():
                self.restart_app()
