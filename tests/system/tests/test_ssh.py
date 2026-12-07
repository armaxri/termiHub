"""SSH infrastructure system tests (ported from tests/e2e/infrastructure/ssh.test.js).

Drives the real app over the test bridge against the Docker SSH containers
(``ssh-password`` on 2201, ``ssh-keys`` on 2203). The ``ssh_fixtures`` session
fixture brings those containers up and skips cleanly when Docker is unavailable.

Each ``SystemTest`` subclass gets its own fresh app instance; methods within a
class share it and run in order. Connection names are uniquified so tabs from
earlier methods never alias later ones.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    MonitoringUi,
    PasswordPromptUi,
    SSH_KEYS_PORT,
    SSH_KEY_PATH,
    SSH_PASSWORD_PORT,
    SSH_USERNAME,
    SSH_X11_PORT,
    SettingsUi,
    SidebarUi,
    ssh_server_control,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = pytest.mark.integration

HOST = "127.0.0.1"


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshPasswordAuth(TerminalUi, TabsUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-01: password authentication opens a working terminal tab."""

    # Live SSH connect: the WKWebView JS thread is starved by the always-on
    # Docker/krunkit VMs during negotiation, so raise the command timeout (#2460).
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    def test_connects_with_password_and_opens_a_tab(self):
        name = unique_name("ssh-pass")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            auth_method="password",
            connect=True,
        )
        self.handle_password_prompt()
        # Answer the fresh app's host-key prompt (#1959): left open it hangs the
        # connect and covers the next test's clicks (#6256).
        self.accept_host_key_prompt()

        tab = self.wait(lambda: self.find_tab(name), what="the SSH tab to open")
        assert tab is not None
        active = self.active_tab()
        assert active is not None and name in (active.get("title") or "")

    def test_terminal_becomes_live_after_connect(self):
        name = unique_name("ssh-live")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            connect=True,
        )
        self.handle_password_prompt()
        # The fresh app does not trust the fixture's host key yet (#1959):
        # unanswered, the handshake hangs and no session is ever created.
        self.accept_host_key_prompt()
        self.wait(lambda: self.find_tab(name), what="the SSH tab")
        # Replaces the old `.xterm` DOM check: a readable terminal session is the
        # bridge-world signal that the terminal rendered and is live.
        self.wait(self.has_terminal, what="the SSH terminal session")


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshPasswordPromptFlow(TabsUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-PASSWORD: the password-prompt modal gates the connection."""

    def test_prompt_appears_on_connect(self):
        name = unique_name("ssh-prompt")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            auth_method="password",
            connect=True,
        )
        self.wait(
            lambda: self.driver.exists("password-prompt-input"),
            what="the password prompt",
        )
        assert self.password_prompt_open()
        self.cancel_password_prompt()

    def test_cancel_does_not_open_a_tab(self):
        before = self.tab_count()
        name = unique_name("ssh-cancel")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            connect=True,
        )
        self.wait(
            lambda: self.driver.exists("password-prompt-input"),
            what="the password prompt",
        )
        self.cancel_password_prompt()
        self.wait(lambda: not self.password_prompt_open(), what="the prompt to close")
        assert self.tab_count() == before

    def test_connects_after_entering_password(self):
        name = unique_name("ssh-enter")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            connect=True,
        )
        self.handle_password_prompt()
        assert self.wait(lambda: self.find_tab(name), what="the SSH tab")


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshKeyAuth(TerminalUi, TabsUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-02: key-based authentication connects without a password prompt."""

    def test_connects_with_key_and_opens_a_tab(self):
        if not SSH_KEY_PATH.exists():
            pytest.skip(f"SSH key fixture missing: {SSH_KEY_PATH}")
        name = unique_name("ssh-key")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_KEYS_PORT,
            username=SSH_USERNAME,
            auth_method="key",
            key_path=str(SSH_KEY_PATH),
            connect=True,
        )
        # Key auth must not raise a password prompt.
        tab = self.wait(lambda: self.find_tab(name), what="the SSH key-auth tab")
        assert tab is not None
        assert not self.password_prompt_open()
        self.wait(self.has_terminal, what="the SSH terminal session")


class TestSshConnectionFailure(ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-03: an unreachable host fails gracefully (no Docker needed)."""

    def test_unreachable_host_is_handled_gracefully(self):
        name = unique_name("ssh-fail")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=19999,  # nothing listening here
            username=SSH_USERNAME,
            connect=True,
        )
        # Save and connect raises the password prompt before connecting; provide the
        # password, then the TCP connection to a closed localhost port fails fast
        # (connection refused). The original WebdriverIO test's only real pass
        # condition was "the app does not hang or crash" — assert exactly that.
        self.handle_password_prompt()
        for _ in range(8):
            assert isinstance(self.driver.get_state(), dict)
            time.sleep(0.25)
        # The prompt must not be left stuck open after the failed attempt.
        assert not self.password_prompt_open()


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshSessionOutput(TerminalUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-05: the SSH terminal is interactive and streams command output."""

    def test_terminal_echoes_command_output(self):
        name = unique_name("ssh-output")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            connect=True,
        )
        self.handle_password_prompt()
        # The fresh app does not trust the fixture's host key yet (#1959):
        # unanswered, the handshake hangs and no session is ever created.
        self.accept_host_key_prompt()
        self.wait(self.has_terminal, what="the SSH terminal session")

        marker = "SYS_SSH_OUTPUT_OK"
        self.run_command(f"echo {marker}")
        assert marker in self.wait_for_output(marker)


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshMonitoring(
    TerminalUi,
    TabsUi,
    ConnectionsUi,
    PasswordPromptUi,
    MonitoringUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
):
    """SSH-08: monitoring follows the active tab between an SSH and a local tab.

    A local shell tab is monitored only once the user turns on Settings ▸
    Monitoring ▸ "Monitor local shells" (#5754). Until then switching to it hides
    the chips; with it on, the status bar re-targets the local machine (labelled
    by the tab).
    """

    MONITOR_LOCAL_SHELLS = "toggle-monitor-local-shells"

    def monitored_host(self) -> str:
        """The monitoring host chip's label, or ``""`` while it is absent."""
        if not self.driver.exists("monitoring-host"):
            return ""
        return self.driver.get_text("monitoring-host").strip()

    def set_monitor_local_shells(self, on: bool) -> None:
        """Set "Monitor local shells" through Settings, waiting until it is saved."""

        def saved() -> bool:
            return bool(self.persisted_settings().get("monitorLocalShells", False))

        if saved() == on:
            return
        self.open_settings_category("monitoring")
        self.wait(
            lambda: self.driver.exists(self.MONITOR_LOCAL_SHELLS), what="Monitor local shells"
        )
        self.driver.click(self.MONITOR_LOCAL_SHELLS)
        self.wait(lambda: saved() == on, what=f"Monitor local shells to be {on}")

    def test_monitoring_tracks_the_active_tab(self):
        self.set_monitor_local_shells(False)
        ssh_name = unique_name("ssh-mon")
        self.create_ssh_connection(
            ssh_name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            connect=True,
        )
        self.handle_password_prompt()
        # The fresh app does not trust the fixture's host key yet (#1959):
        # unanswered, the handshake hangs and no session is ever created.
        self.accept_host_key_prompt()
        ssh_tab = self.wait(lambda: self.find_tab(ssh_name), what="the SSH tab")

        # Monitoring targets the SSH host while the SSH tab is active.
        self.wait(
            lambda: HOST in self.monitored_host(),
            what="monitoring to target the SSH host",
        )

        # Open a local shell tab — it becomes active, and by default it is not
        # monitored: every monitoring chip goes away.
        self.driver.click("terminal-view-new-terminal")
        self.wait(self.has_terminal, what="the local terminal")
        self.wait(
            lambda: not self.monitoring_visible(),
            what="monitoring to leave the local tab",
        )

        # Switch back to the SSH tab — monitoring targets the SSH host again.
        self.switch_to_tab(ssh_tab["id"])
        self.wait(
            lambda: HOST in self.monitored_host(),
            what="monitoring to return to the SSH host",
        )

        # Opted in, a local shell tab re-targets monitoring at the local machine.
        self.set_monitor_local_shells(True)
        self.driver.click("terminal-view-new-terminal")
        self.wait(self.has_terminal, what="the second local terminal")
        self.wait(
            lambda: (lambda h: h != "" and HOST not in h)(self.monitored_host()),
            what="monitoring to follow the local tab",
        )

        # And the SSH tab gets it back.
        self.switch_to_tab(ssh_tab["id"])
        self.wait(
            lambda: HOST in self.monitored_host(),
            what="monitoring to return to the SSH host once more",
        )


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestSshServerDisconnect(TerminalUi, TabsUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """SSH-06: a mid-session server-side disconnect surfaces the disconnect UX.

    The WebdriverIO suite left this unimplemented because stopping the shared
    ``ssh-password`` container mid-test would break the sibling SSH suites that
    share it. Instead of touching the container, :class:`SshServerControl` kills
    only the single sshd session *this* test opened — identified by diffing the
    session-PID set around the connect — so the container keeps serving every
    other suite untouched (#1650). The abrupt ``SIGKILL`` (not a clean logout) is
    a genuine server-side drop, so the client classifies it as a dropped session
    (``terminal-exit`` with ``reason: "dropped"``) and shows the disconnect
    overlay rather than entering the calmer clean-exit / view-mode path.
    """

    # Live SSH connect + disconnect: raise the command timeout to ride out the
    # WKWebView JS-thread starvation under the always-on Docker/krunkit VMs (#2460).
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    def _connect_and_drop(self, name: str, *, marker: str | None = None) -> str:
        """Connect a password SSH tab, optionally echo ``marker``, then drop it.

        Returns the tab id once the client has marked the session exited and the
        disconnect overlay is up.
        """
        # The container exec, or on the macOS native sshd (#5421) a key-auth ssh
        # exec as the fixture user that kills its per-connection sshd process;
        # on Windows (#5449) the elevated fixture ends the SYSTEM-run connection.
        control = ssh_server_control()
        if not control.available:
            pytest.skip("no container runtime to drop the SSH session server-side")

        # The overlay's controls carry no tab id, and an inactive tab keeps its
        # overlay mounted: a dropped tab left by an earlier test (or a rerun)
        # would take the bare-testid clicks and reads below. On nightly
        # 2026-10-07 "View scrollback" dismissed the previous test's overlay
        # and this tab's never closed. Start from an empty tab strip.
        self.close_all_tabs()

        # Baseline sshd sessions (and this app's client ports) before this test
        # connects, so the session this connection spawns can be isolated and
        # killed alone. On the native sshd a parallel worker's connection also
        # appears meanwhile; only the one whose peer is this app counts (#6600).
        before = control.session_snapshot(self.app.pid)

        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            # Auto-Reconnect is on by default (PARITY-008); this scenario verifies
            # the manual disconnect overlay, so opt out of the automatic redrive.
            auto_reconnect=False,
            connect=True,
        )
        self.handle_password_prompt()
        # Trust the server's host key so the handshake completes — otherwise the
        # #1959 prompt blocks it and no server-side session is ever created (#2447).
        self.accept_host_key_prompt()
        tab = self.wait(lambda: self.find_tab(name), what="the SSH tab")
        self.wait(self.has_terminal, what="the SSH terminal session")
        tab_id = tab["id"]

        if marker is not None:
            # Split the marker in the typed command so only the echoed output (not
            # the command line itself) can satisfy the wait.
            head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
            self.run_command(f"echo {head}''{tail}")
            self.wait_for_output(marker, tab_id=tab_id)

        # Drop *only* this connection's sshd session at the server. The server-side
        # sshd session process appears asynchronously *after* the client initiates
        # the connection, and ``has_terminal`` above only proves the xterm mounted
        # and is readable — which happens while the tab is still ``terminalConnecting``,
        # a moment before the SSH handshake registers the session on the server. A
        # single-shot read therefore raced and saw an empty diff (#2447); poll until
        # the new session PID appears instead.
        new_pids = self.wait(
            lambda: control.new_sessions(before, self.app.pid) or False,
            what="a new sshd session for the SSH connection",
        )
        control.kill_sessions(new_pids)

        # The client must surface the disconnect: the tab's session is marked
        # exited and the disconnect overlay (offering a reconnect) appears.
        self.wait(
            lambda: self.terminal_session_exited(tab_id),
            what="the SSH tab to be marked disconnected",
        )
        self.wait(
            lambda: self.driver.exists("terminal-disconnect-overlay"),
            what="the disconnect overlay",
        )
        return tab_id

    def test_handles_server_disconnect(self):
        name = unique_name("ssh-disconnect")
        self._connect_and_drop(name)

        # This is the reconnect/error UX the scenario exists to verify — not
        # weakened to a bare "did not crash" check.
        assert self.driver.exists("terminal-disconnect-overlay")
        assert self.driver.exists("terminal-disconnect-reconnect-btn")

        # A dropped session must leave the tab in place (disconnect ≠ tab closed),
        # so the user can read the scrollback and reconnect.
        assert self.find_tab(name) is not None

    # ── MT-SSH-24 / MT-SSH-25: view mode after a server-side drop ────────────
    def test_view_mode_keeps_scrollback_and_enter_offers_reconnect(self):
        marker = "TH_VIEWMODE_SCROLLBACK_4417"
        tab_id = self._connect_and_drop(unique_name("ssh-viewmode"), marker=marker)

        # MT-SSH-24: the strip's dismiss (x) turns the overlay into view mode — a
        # thin banner that names the end as the strip did (#5955) — and the
        # earlier output is still in the buffer (the drop must not wipe the
        # scrollback).
        self.driver.click("terminal-disconnect-dismiss-btn")
        self.wait(
            lambda: not self.driver.exists("terminal-disconnect-overlay"),
            what="the disconnect overlay to close",
        )
        self.wait(
            lambda: self.driver.exists("terminal-view-mode-banner"),
            what="the view-mode banner",
        )
        banner = self.driver.get_text("terminal-view-mode-banner")
        assert "Session ended" in banner, banner
        assert marker in self.driver.read_terminal(tab_id), (
            "view mode must keep the pre-disconnect scrollback"
        )

        # MT-SSH-25: Enter in view mode offers a reconnect instead of typing into
        # the dead session. xterm only handles keydown on its hidden input, which
        # the terminal tags per tab for the bridge.
        terminal_input = f"terminal-input-{tab_id}"
        self.driver.press_key("Enter", terminal_input)
        self.wait(
            lambda: self.driver.exists("terminal-reconnect-prompt"),
            what="the reconnect prompt after Enter in view mode",
        )
        assert "Would you like to reconnect?" in self.driver.get_text(
            "terminal-reconnect-prompt"
        )
        assert self.driver.exists("terminal-reconnect-prompt-reconnect-btn")

        # "Stay in view mode" closes the prompt and leaves the tab in view mode.
        self.driver.click("terminal-reconnect-prompt-stay-btn")
        self.wait(
            lambda: not self.driver.exists("terminal-reconnect-prompt"),
            what="the reconnect prompt to close",
        )
        assert self.driver.exists("terminal-view-mode-banner")
        assert marker in self.driver.read_terminal(tab_id)

        # Enter again re-offers it; "Reconnect" starts a fresh session in the tab.
        self.driver.press_key("Enter", terminal_input)
        self.wait(
            lambda: self.driver.exists("terminal-reconnect-prompt"),
            what="the reconnect prompt a second time",
        )
        self.driver.click("terminal-reconnect-prompt-reconnect-btn")

        def reconnected() -> bool:
            # The credential may or may not be re-requested; answer it if asked.
            if self.password_prompt_open():
                self.handle_password_prompt()
            return (
                not self.terminal_session_exited(tab_id)
                and not self.driver.exists("terminal-reconnect-prompt")
                and not self.driver.exists("terminal-view-mode-banner")
            )

        self.wait(reconnected, what="the tab to reconnect to a fresh session")
        self.run_command("echo TH_RECON''NECTED_OK")
        self.wait_for_output("TH_RECONNECTED_OK", tab_id=tab_id)


def _local_x_server_available() -> bool:
    """Whether the host running the app has a local X server to forward to.

    termiHub only injects ``DISPLAY`` into the remote shell when its X11
    forwarder starts, which needs a local X server (an Xvfb/Xorg display on
    Linux, XQuartz on macOS). Without one the connect degrades gracefully (no
    ``DISPLAY``; covered headlessly by ``core/tests/ssh_x11.rs``), so the
    DISPLAY assertion below is only meaningful where a server exists.
    """
    if sys.platform == "win32":
        return False
    if os.environ.get("DISPLAY"):
        return True
    x11_dir = Path("/tmp/.X11-unix")
    return x11_dir.is_dir() and any(p.name.startswith("X") for p in x11_dir.iterdir())


@pytest.mark.usefixtures("ssh_x11_fixtures")
class TestSshX11Display(TerminalUi, TabsUi, ConnectionsUi, PasswordPromptUi, SystemTest):
    """MT-SSH-16: an X11-forwarding SSH session gets a forwarded ``$DISPLAY``.

    Moved out of the guided-manual ``test_external_app.py`` X11 test: the
    ``ssh-x11`` fixture ships ``X11Forwarding yes`` + ``xauth``, so a session
    opened with X11 forwarding on (opt-in since #5555) must export
    ``DISPLAY=localhost:N.0`` in the remote shell — no operator needed. Only the
    "an X window appears" step stays manual.
    """

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    def test_x11_session_sets_forwarded_display(self):
        if not _local_x_server_available():
            pytest.skip("no local X server to forward to (DISPLAY unset, no /tmp/.X11-unix)")

        name = unique_name("x11-display")
        # X11 forwarding is opt-in (#5555, test_ssh_x11_defaults_off), so
        # the test turns it on.
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_X11_PORT,
            username=SSH_USERNAME,
            connect=True,
            x11_forwarding=True,
        )
        self.handle_password_prompt()
        self.accept_host_key_prompt()
        tab = self.wait(lambda: self.find_tab(name), what="the X11 SSH tab")
        self.wait(self.has_terminal, what="the X11 SSH terminal")

        # A unique marker keeps the typed command line ('$DISPLAY') from matching
        # before the echoed value does.
        self.run_command("echo TH_X11_DISPLAY=$DISPLAY")
        output = self.wait_for_output("TH_X11_DISPLAY=localhost:", tab_id=tab["id"])
        assert "TH_X11_DISPLAY=localhost:" in output, (
            "no forwarded $DISPLAY in the remote shell — X11 forwarding was not "
            "negotiated"
        )


    def test_running_x_server_is_adopted_without_a_setup_prompt(self):
        """The adopt half of MT-SSH-50 (#4965): a running X server is adopted.

        Connecting with X11 forwarding while an X server already runs (Xvfb on
        CI) must not prompt to set one up: the connect forwards to it, and Open
        Connections lists it as an adopted, external X server, never a managed
        one or the "No X server / Set up" row. The Wayland-only half is
        ``test_ssh_x11_wayland.py``.
        """
        if not sys.platform.startswith("linux"):
            pytest.skip("X server adoption is graded on Linux (macOS: MT-SSH-51, Windows: MT-SSH-52)")
        if not _local_x_server_available():
            pytest.skip("no local X server to forward to (DISPLAY unset, no /tmp/.X11-unix)")

        name = unique_name("x11-adopt")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_X11_PORT,
            username=SSH_USERNAME,
            connect=True,
            x11_forwarding=True,
        )
        self.handle_password_prompt()
        self.accept_host_key_prompt()
        tab = self.wait(lambda: self.find_tab(name), what="the X11 SSH tab")
        self.wait(self.has_terminal, what="the X11 SSH terminal")
        self.run_command("echo TH_X11_ADOPT=$DISPLAY")
        self.wait_for_output("TH_X11_ADOPT=localhost:", tab_id=tab["id"])
        assert not self.driver.exists("x-server-connect-consent-dialog"), (
            "connecting with a running X server prompted to set one up"
        )

        self.driver.click("activity-bar-settings")
        self.wait(
            lambda: self.driver.exists("settings-menu-open-connections"),
            what="the settings menu",
        )
        self.driver.click("settings-menu-open-connections")
        self.wait(
            lambda: self.driver.exists("open-connections-x-server-row"),
            what="the adopted X server row in Open Connections",
        )
        row = self.driver.get_text("open-connections-x-server-row")
        assert "External X server" in row and "external" in row, row
        assert not self.driver.exists("open-connections-x-server-setup")
        self.dismiss_menu()
        self.close_all_tabs()

    @pytest.mark.requires_tools("xdotool", platforms=("linux",))
    def test_forwarded_x11_client_opens_a_window_on_the_local_display(self):
        """MT-XPLAT-03, MT-SSH-15: a remote X11 client's window appears locally.

        Runs ``xeyes`` in an X11-forwarded session and asks the local X server
        (Xvfb on CI) for the window with ``xdotool search`` — the "a window
        appears" step the guided check used to leave to an operator (#4932).
        Linux only: macOS needs XQuartz (MT-SSH-51) and Windows a VcXsrv
        install (MT-SSH-52).
        """
        if not sys.platform.startswith("linux"):
            pytest.skip("the X11 window grade is Linux-only (macOS: MT-SSH-51, Windows: MT-SSH-52)")
        if not _local_x_server_available():
            pytest.skip("no local X server to forward to (DISPLAY unset, no /tmp/.X11-unix)")
        xdotool = shutil.which("xdotool")
        if xdotool is None:
            # On CI the session-start tool preflight already stopped the lane (#5340).
            pytest.skip("xdotool is not installed (apt install xdotool)")

        name = unique_name("x11-window")
        self.create_ssh_connection(
            name,
            host=HOST,
            port=SSH_X11_PORT,
            username=SSH_USERNAME,
            connect=True,
            x11_forwarding=True,
        )
        self.handle_password_prompt()
        self.accept_host_key_prompt()
        tab = self.wait(lambda: self.find_tab(name), what="the X11 SSH tab")
        self.wait(self.has_terminal, what="the X11 SSH terminal")
        title = f"thub-x11-{name}"
        self.run_command(f"xeyes -name {title} & echo TH_X11''_STARTED")
        self.wait_for_output("TH_X11_STARTED", tab_id=tab["id"])

        def window_ids() -> list[str]:
            done = subprocess.run(
                [xdotool, "search", "--classname", title],
                capture_output=True, text=True, timeout=10, check=False,
            )
            return done.stdout.split()

        try:
            assert self.wait(window_ids, timeout=30.0, what=f"the forwarded {title} window")
        finally:
            self.run_command("kill %1")
            self.close_all_tabs()


# SSH-07 (X11 forwarding) was left unimplemented in the WebdriverIO suite because
# it needs an X server on the host; automated end-to-end X11 forwarding is instead
# covered by core/tests/ssh_x11.rs (a fake loopback X server, no host display).
@pytest.mark.skip(
    reason="needs an X server on the host (SSH-07); automated end-to-end X11 "
    "forwarding is instead covered by core/tests/ssh_x11.rs, which uses a fake "
    "loopback X server and needs no host display (issue #1304)"
)
def test_forwards_x11_applications():
    ...
