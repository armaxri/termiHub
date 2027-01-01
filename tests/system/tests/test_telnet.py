"""Telnet infrastructure system tests.

Drives the real app over the test bridge against the Docker telnet container
(``telnet-server`` — ``in.telnetd`` via xinetd, published on 2301). The
``telnet_fixtures`` session fixture brings it up and skips cleanly when no
container runtime is available.

Each ``SystemTest`` subclass gets its own fresh app instance; methods within a
class share it and run in order. Connection names are uniquified so tabs from
earlier methods never alias later ones.
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass
from typing import Optional

import pytest

from termihub_harness import (
    NATIVE_SSH_TARGET,
    REMOTE_AGENT_PORT,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_USERNAME,
    AgentUi,
    ConnectionsUi,
    LayoutUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TELNET_HOST,
    TELNET_PORT,
    TELNET_SERVICE,
    TerminalUi,
    unique_name,
)
from termihub_harness.product_run.telnet_server import (
    AYT_ANSWER,
    PROMPT,
    TelnetServer,
    TelnetSession,
    TelnetUnavailable,
)

pytestmark = pytest.mark.integration

#: The account on the in-test telnet server (a test constant, never a secret).
DROP_USER = "telnet-drop"
DROP_PASSWORD = "telnet-drop-pw"
OVERLAY = "terminal-disconnect-overlay"
RECONNECT_BTN = "terminal-disconnect-reconnect-btn"


@pytest.mark.usefixtures("telnet_fixtures")
class TestTelnetConnect(TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """TELNET-01: connect to the telnet server and see its banner."""

    def test_connects_and_opens_a_tab(self):
        name = unique_name("telnet-conn")
        self.create_telnet_connection(
            name, host=TELNET_HOST, port=TELNET_PORT, connect=True
        )

        tab = self.wait(lambda: self.find_tab(name), what="the telnet tab to open")
        assert tab is not None
        active = self.active_tab()
        assert active is not None and name in (active.get("title") or "")

    def test_terminal_becomes_live_and_shows_banner(self):
        name = unique_name("telnet-banner")
        self.create_telnet_connection(
            name, host=TELNET_HOST, port=TELNET_PORT, connect=True
        )
        self.wait(lambda: self.find_tab(name), what="the telnet tab")
        # Replaces the old `.xterm` DOM check: a readable terminal session is the
        # bridge-world signal the terminal rendered and is live. Unlike the
        # WebdriverIO suite (which could not read the xterm canvas), the bridge
        # can assert the server actually streamed its login banner back.
        self.wait(self.has_terminal, what="the telnet terminal session")
        output = self.wait_for_output("login:")
        assert "login:" in output


@pytest.mark.usefixtures("telnet_fixtures")
class TestTelnetIo(TerminalUi, ConnectionsUi, SystemTest):
    """TELNET-02: the telnet terminal is interactive (send + receive)."""

    def test_terminal_round_trips_input(self):
        name = unique_name("telnet-io")
        self.create_telnet_connection(
            name, host=TELNET_HOST, port=TELNET_PORT, connect=True
        )
        self.wait(self.has_terminal, what="the telnet terminal session")
        # Wait for the login prompt so the server is ready to read input.
        self.wait_for_output("login:")

        # The original WebdriverIO TELNET-02 only checked that an xterm existed;
        # the bridge can prove the session is interactive end to end: sending a
        # username makes ``login`` advance from "login:" to the "Password:"
        # prompt (the username itself is not echoed by this server).
        self.run_command("testuser")
        assert "Password:" in self.wait_for_output("Password:")


class TestTelnetConnectionFailure(ConnectionsUi, SystemTest):
    """TELNET-03: an unreachable host fails gracefully (no container needed)."""

    def test_unreachable_host_is_handled_gracefully(self):
        name = unique_name("telnet-fail")
        self.create_telnet_connection(
            name,
            host=TELNET_HOST,
            port=19998,  # nothing listening here
            connect=True,
        )
        # The original WebdriverIO test's only real pass condition was "the app
        # does not hang or crash" — assert exactly that: the bridge keeps
        # answering while the connection attempt to a closed port fails fast.
        for _ in range(8):
            assert isinstance(self.driver.get_state(), dict)
            time.sleep(0.25)


@pytest.fixture(scope="class")
def telnet_drop_server(request, tmp_path_factory):
    """An unprivileged loopback telnet server the test can drop server-side.

    The product run's server (:mod:`termihub_harness.product_run.telnet_server`,
    #5574): a real login and ``/bin/sh`` on a pty with a scratch ``HOME`` and no
    history file. Its :meth:`~TelnetServer.drop_all` closes the client sockets
    from the server side, which the Docker ``telnet-server`` fixture cannot do
    for one session without killing ``in.telnetd`` in the container.
    """
    try:
        srv = TelnetServer(
            tmp_path_factory.mktemp("telnet-drop-home"),
            username=DROP_USER,
            password=DROP_PASSWORD,
        )
        srv.start()
    except TelnetUnavailable as exc:
        pytest.fail(f"the in-test telnet server did not start: {exc}")
    request.cls.server = srv
    yield srv
    srv.stop()


@pytest.mark.skipif(
    sys.platform.startswith("win"), reason="the in-test telnet server needs a POSIX pty"
)
@pytest.mark.usefixtures("telnet_drop_server")
class TestTelnetServerDisconnect(TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """TELNET-04: a server-side close ends the session; Reconnect starts a new one.

    Regression for #5569: the telnet reader used to treat end-of-stream as "no
    data yet", so the tab stayed ``connected`` with no overlay after the server
    closed the connection. Telnet auto-reconnect is off by default (#5390), so
    the drop lands on the manual disconnect overlay without opting out.
    """

    server: TelnetServer

    def _wait_tail(self, tab_id: str, suffix: str, what: str) -> None:
        """Wait until the terminal's last non-blank text ends with ``suffix``.

        The tail, not a plain substring: after Reconnect the scrollback still
        holds the first session's ``login:`` and prompt, which must not satisfy
        the wait for the new session's.
        """
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith(suffix),
            what=what,
        )

    def _login_and_echo(self, tab_id: str, marker: str) -> None:
        """Log in on the current session and prove the shell runs a command."""
        self._wait_tail(tab_id, "login:", "the telnet login prompt")
        self.driver.terminal_input(f"{DROP_USER}\r", tab_id=tab_id)
        self._wait_tail(tab_id, "Password:", "the telnet password prompt")
        self.driver.terminal_input(f"{DROP_PASSWORD}\r", tab_id=tab_id)
        self.wait(lambda: self.server.latest().logged_in, what="the server to accept the login")
        self._wait_tail(tab_id, PROMPT.strip(), "the telnet shell prompt")
        # Split the marker in the typed command so only the echoed output (not
        # the command line itself) can satisfy the wait.
        head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
        self.driver.terminal_input(f"echo {head}''{tail}\r", tab_id=tab_id)
        self.wait_for_output(marker, tab_id=tab_id)

    def test_server_close_shows_overlay_and_reconnect_restores_session(self):
        srv = self.server
        # The overlay's controls carry no tab id, and an inactive tab keeps its
        # overlay mounted: start from an empty tab strip (see test_ssh.py).
        self.close_all_tabs()

        name = unique_name("telnet-drop")
        self.create_telnet_connection(name, host="127.0.0.1", port=srv.port, connect=True)
        tab_id = self.wait(lambda: self.find_tab(name), what="the telnet tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            what="the telnet tab to report connected",
        )
        self._login_and_echo(tab_id, "TH_TELNET_BEFORE_DROP_5578")

        sessions_before = len(srv.sessions)
        assert srv.drop_all() >= 1, "the server had no client connection to close"

        # The #5569 bug: the tab kept reporting connected after the server left.
        self.wait(
            lambda: self.terminal_session_exited(tab_id),
            timeout=30.0,
            what="the telnet tab to be marked disconnected after the server closed it (#5569)",
        )
        assert self.terminal_session_status(tab_id) != "connected"
        self.wait(lambda: self.driver.exists(OVERLAY), what="the disconnect overlay")
        assert self.driver.exists(RECONNECT_BTN), "the disconnect overlay has no Reconnect button"
        # Disconnect is not tab close: the tab stays so the user can reconnect.
        assert self.find_tab(name) is not None, "the dropped telnet tab was closed"

        self.driver.click(RECONNECT_BTN)
        self.wait(
            lambda: len(srv.sessions) > sessions_before,
            timeout=30.0,
            what="Reconnect to open a new server-side telnet session",
        )
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected"
            and not self.driver.exists(OVERLAY),
            timeout=30.0,
            what="the tab to reconnect with the overlay gone",
        )
        self._login_and_echo(tab_id, "TH_TELNET_AFTER_RECONNECT_5578")


#: The strip a rejected or timed-out auto-login shows above the terminal (#8752).
AUTO_LOGIN_STRIP = "auto-login-failure-strip"
#: A wrong password for the in-test server's account (a test constant).
WRONG_PASSWORD = "telnet-wrong-pw-8752"


@pytest.mark.skipif(
    sys.platform.startswith("win"), reason="the in-test telnet server needs a POSIX pty"
)
@pytest.mark.usefixtures("telnet_drop_server")
class TestTelnetAutoLoginRejected(
    PasswordPromptUi, TerminalUi, TabsUi, ConnectionsUi, SystemTest
):
    """TELNET-05: a rejected auto-login says so above the terminal (#8752).

    The server answers the wrong password with ``Login incorrect`` and asks for
    the login again. Auto-login must not retry (that could lock the account),
    keep the session open for a manual sign-in, and show the "Auto-login was
    rejected" strip with Update credentials, never the password.
    """

    server: TelnetServer

    def test_wrong_password_shows_the_rejected_strip(self):
        srv = self.server
        self.close_all_tabs()
        name = unique_name("telnet-auto-rejected")
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("telnet")
        self.wait(lambda: self.driver.exists("field-host"), what="the telnet fields")
        self.driver.type("field-host", "127.0.0.1")
        self.driver.type("field-port", str(srv.port))
        self.driver.select("field-authMethod", "password")
        self.wait(lambda: self.driver.exists("field-username"), what="the login fields")
        self.driver.type("field-username", DROP_USER)
        # With no credential store chosen yet the form has no Password field:
        # termiHub asks for it at connect instead.
        if self.driver.exists("field-password"):
            self._type_form_password(WRONG_PASSWORD)
        before = len(srv.sessions)
        self._click_editor_save(True)
        asked = self.wait(
            lambda: "asked" if self.password_prompt_open()
            else ("tab" if self.find_tab(name) else None),
            timeout=30.0,
            what="the password prompt or the tab",
        )
        if asked == "asked":
            self.handle_password_prompt(WRONG_PASSWORD)
        tab_id = self.wait(lambda: self.find_tab(name), what="the telnet tab")["id"]

        self.wait(
            lambda: self.driver.exists(AUTO_LOGIN_STRIP),
            timeout=30.0,
            what="the auto-login rejected strip",
        )
        text = self.driver.get_text(AUTO_LOGIN_STRIP)
        assert "Auto-login was rejected" in text, text
        assert self.driver.exists("terminal-credential-reentry-open-btn")
        assert WRONG_PASSWORD not in text, "the strip showed the password"  # unbound: typed secret
        assert WRONG_PASSWORD not in self.driver.read_terminal(tab_id), "the password was shown"

        # One attempt, never a retry; the session stays open at the login prompt.
        session = srv.sessions[before]
        assert session.logins == [(DROP_USER, False)], session.logins
        assert self.terminal_session_status(tab_id) == "connected"


#: The Docker telnet container's port inside the compose network (not published).
TELNET_CONTAINER_PORT = 23
#: The Docker telnet container's account (``tests/docker/telnet-server``).
TELNET_CONTAINER_USER = "testuser"
TELNET_CONTAINER_PASSWORD = "testpass"
#: Why the agent-hosted case skips on Windows: its agent host is this computer,
#: and the host-side telnet server needs a POSIX pseudo-terminal.
AGENT_TELNET_WINDOWS_REASON = (
    "the agent-hosted telnet test's host-side telnet server needs a POSIX pty"
)


@dataclass(frozen=True)
class AgentTelnetTarget:
    """A telnet server as the deployed agent's host reaches it."""

    host: str
    port: int
    username: str
    #: The in-test server, when the target is one (its logins are readable).
    server: Optional[TelnetServer]


@pytest.fixture(scope="class")
def agent_telnet_target(request):
    """A telnet server the ``remote_agent_fixtures`` agent host can reach (#8768).

    On the Linux lanes the agent runs in the ``remote-agent`` container, whose
    loopback is not this computer's: the target is the Docker ``telnet-server``
    by its compose service name on the shared ``test-net``. On the macOS native
    sshd lane the agent host is this computer, so the target is the same
    loopback :func:`telnet_drop_server` TELNET-04 and TELNET-05 use.
    """
    if NATIVE_SSH_TARGET is not None:
        srv = request.getfixturevalue("telnet_drop_server")
        target = AgentTelnetTarget("127.0.0.1", srv.port, DROP_USER, srv)
    else:
        request.getfixturevalue("telnet_fixtures")
        target = AgentTelnetTarget(
            TELNET_SERVICE, TELNET_CONTAINER_PORT, TELNET_CONTAINER_USER, None
        )
    request.cls.target = target
    return target


class AgentTelnetCase(AgentUi, SettingsUi, PasswordPromptUi, SidebarUi, TerminalUi, TabsUi):
    """Shared steps of the agent-hosted telnet tests: a connected agent, cleanup."""

    @pytest.fixture(autouse=True)
    def _cleanup(self):
        yield
        self.dismiss_connection_error_if_present()
        self.switch_to_connections_sidebar()
        for agent in self.remote_agents():
            if agent.get("connectionState") not in (None, "disconnected"):
                self.disconnect_agent(agent["name"])
        self.close_all_tabs()

    def _connected_agent(self) -> dict:
        """Create and connect an agent on the deployed-agent host."""
        name = unique_name("agent-telnet")
        agent = self.create_deployed_agent(
            name,
            host=SSH_HOST,
            port=REMOTE_AGENT_PORT,
            username=SSH_USERNAME,
            password=SSH_PASSWORD,
        )
        self.connect_agent(name)
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_agent_connected(name)
        return agent


@pytest.mark.skipif(sys.platform.startswith("win"), reason=AGENT_TELNET_WINDOWS_REASON)
@pytest.mark.usefixtures("remote_agent_fixtures", "agent_telnet_target")
@pytest.mark.native_sshd
class TestAgentTelnetAutoLoginRejected(AgentTelnetCase, SystemTest):
    """TELNET-06: a rejected auto-login on an agent-hosted telnet session (#8768).

    The agent hosts the telnet session and its backend sees the device answer
    the wrong password with the login prompt again. The agent forwards that
    as ``connection.autoLoginFailure`` and the desktop tab shows the same
    "Auto-login was rejected" strip as a direct session (#8761), never the
    password. Edit connection opens the agent's saved definition on its
    password.
    """

    target: AgentTelnetTarget

    def _editor_tab_for(self, def_id: str) -> Optional[dict]:
        """The active tab when it is the agent-definition editor of ``def_id``."""
        tab = self.active_tab() or {}
        meta = tab.get("connectionEditorMeta") or {}
        return tab if meta.get("agentDefinitionId") == def_id else None

    def test_agent_hosted_wrong_password_shows_the_rejected_strip(self):
        target = self.target
        self.close_all_tabs()
        agent = self._connected_agent()
        definition = self.create_agent_definition(
            agent["name"],
            unique_name("agent-telnet-auto-rejected"),
            session_type="telnet",
            selects={"authMethod": "password"},
            fields={
                "host": target.host,
                "port": str(target.port),
                "username": target.username,
                "password": WRONG_PASSWORD,
            },
        )
        before_sessions = len(target.server.sessions) if target.server else 0
        before_tabs = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before_tabs, what="the agent telnet tab")
        tab_id = self.wait(lambda: self.active_tab(), what="the active agent telnet tab")["id"]

        self.wait(
            lambda: self.driver.exists(AUTO_LOGIN_STRIP),
            timeout=45.0,
            what="the auto-login rejected strip on the agent-hosted telnet tab",
        )
        text = self.driver.get_text(AUTO_LOGIN_STRIP)
        assert "Auto-login was rejected" in text, text
        assert WRONG_PASSWORD not in text, "the strip showed the password"  # unbound: typed secret
        assert WRONG_PASSWORD not in self.driver.read_terminal(tab_id), "the password was shown"
        assert self.terminal_session_status(tab_id) == "connected"
        if target.server is not None:
            # One attempt, never a retry (the container's login is not readable).
            session = target.server.sessions[before_sessions]
            assert session.logins == [(target.username, False)], session.logins

        # Edit connection opens the agent's saved definition on its password.
        self.driver.click("auto-login-failure-edit-btn")
        tab = self.wait(
            lambda: self._editor_tab_for(definition["id"]),
            what="the agent-definition editor of the telnet definition",
        )
        meta = tab["connectionEditorMeta"]
        assert meta.get("connectionId") == agent["id"], meta
        assert (meta.get("focusRequest") or {}).get("field") == "password", meta
        self.wait(lambda: self.driver.exists("field-password"), what="the Password field")


#: The terminal toolbar's "…" menu row for a telnet tab's Send break (#9546,
#: ``TelnetMenuItems`` with the ``terminal-view`` prefix).
TELNET_BREAK_ROW = "terminal-view-telnet-break"
#: The palette row of the one Send break action for serial and telnet tabs.
PALETTE_SEND_BREAK = "command-palette-item-command:serial-send-break"
PALETTE_INPUT = "command-palette-input"
#: A control outside the terminal for the palette chord, so xterm does not
#: swallow it (as ``WindowsUi.move_all_tabs_via_palette`` does).
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"
#: The scrollback marker ("— break sent 12:04:31 —", ``serialLine.marker.break``
#: in ``app/src/i18n/catalog.ts``), without the time.
BREAK_MARKER = "break sent"


@pytest.mark.skipif(
    sys.platform.startswith("win"), reason="the in-test telnet server needs a POSIX pty"
)
@pytest.mark.usefixtures("telnet_drop_server")
class TestTelnetSendBreak(LayoutUi, TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """TELNET-07: Send break on a telnet tab sends ``IAC BRK`` to the server (#9569).

    The in-test server records every two-byte telnet command its client sends
    (:attr:`TelnetSession.simple_commands`): a recorded ``BRK`` means the bytes
    ``FF F3`` reached it. Both entry points of #9546 are driven, the terminal
    toolbar's "…" menu and the command palette, and each leaves one
    "— break sent … —" marker in the scrollback without ending the session.
    """

    server: TelnetServer

    def reset_before_rerun(self) -> None:
        self.close_command_palette()
        self.driver.close_menus()

    def _markers(self, tab_id: str) -> int:
        return self.driver.read_terminal(tab_id, join_full_width_rows=True).count(BREAK_MARKER)

    def _assert_one_more_break(
        self, session: TelnetSession, tab_id: str, breaks: int, markers: int, via: str
    ) -> None:
        """The server got exactly one more ``IAC BRK`` and the scrollback one more marker."""
        self.wait(
            lambda: session.breaks > breaks,
            timeout=15.0,
            what=f"the telnet server to receive IAC BRK (FF F3) from the {via}",
        )
        self.wait(
            lambda: self._markers(tab_id) > markers,
            timeout=15.0,
            what=f"the {BREAK_MARKER!r} scrollback marker after the {via}",
        )
        assert session.breaks == breaks + 1, (
            f"the {via} sent {session.breaks - breaks} breaks, not one: "
            f"{session.simple_commands}"
        )
        assert self.terminal_session_status(tab_id) == "connected", (
            f"the telnet session ended after Send break from the {via}"
        )

    def _run_send_break_from_palette(self) -> None:
        mac = sys.platform == "darwin"
        self.driver.press_key("p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, "Send break")
        self.wait(
            lambda: self.driver.exists(PALETTE_SEND_BREAK),
            what="the palette's Send break command",
        )
        assert self.driver.get_attribute(PALETTE_SEND_BREAK, "aria-disabled") != "true", (
            "the palette's Send break is unavailable on a telnet tab"
        )
        self.driver.click(PALETTE_SEND_BREAK)
        self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")

    def test_send_break_from_menu_and_palette_sends_iac_brk(self):
        srv = self.server
        self.close_all_tabs()
        sessions_before = len(srv.sessions)

        name = unique_name("telnet-break")
        self.create_telnet_connection(name, host="127.0.0.1", port=srv.port, connect=True)
        tab_id = self.wait(lambda: self.find_tab(name), what="the telnet tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            what="the telnet tab to report connected",
        )
        # The login prompt: the server has negotiated and reads the client.
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith("login:"),
            what="the telnet login prompt",
        )
        self.wait(lambda: len(srv.sessions) > sessions_before, what="the server-side session")
        session = srv.sessions[sessions_before]
        assert session.breaks == 0, f"a break before Send break: {session.simple_commands}"

        # From the terminal toolbar's "…" menu.
        markers = self._markers(tab_id)
        self.invoke_terminal_toolbar_action(TELNET_BREAK_ROW)
        self._assert_one_more_break(session, tab_id, 0, markers, '"…" menu')

        # From the command palette, on the same (active) telnet tab.
        markers = self._markers(tab_id)
        self._run_send_break_from_palette()
        self._assert_one_more_break(session, tab_id, 1, markers, "command palette")


@pytest.mark.skipif(sys.platform.startswith("win"), reason=AGENT_TELNET_WINDOWS_REASON)
@pytest.mark.usefixtures("remote_agent_fixtures", "agent_telnet_target")
@pytest.mark.native_sshd
class TestAgentTelnetSendBreak(LayoutUi, AgentTelnetCase, SystemTest):
    """TELNET-08: Send break on an agent-hosted telnet tab sends ``IAC BRK`` (#9589).

    The agent hosts the telnet session; **Send break** in the terminal "…" menu
    goes to it as ``connection.telnetCommand`` (#9568, agent protocol 0.67.0) and
    the agent writes ``IAC BRK`` to the telnet server. The scrollback gets one
    "— break sent … —" marker, which the app writes only once the agent
    confirms, and the session stays open.

    Where the agent host reaches the in-test server (the macOS native sshd
    lane, see :func:`agent_telnet_target`), its recorded two-byte commands
    prove the bytes ``FF F3`` arrived exactly once. On the Linux lanes the
    target is the Docker ``telnet-server``, whose received bytes the test
    cannot read, so there the marker is the proof the agent sent it.

    On the Docker target the test logs in before Send break (#10032). Its
    inetutils ``telnetd`` turns ``IAC BRK`` into the pty's QUIT character, so a
    ``/bin/login`` still at the username prompt gets SIGQUIT, exits, and the
    server closes the connection: the final "connected" check would race that
    close. An interactive bash ignores SIGQUIT, so after the login the session
    must stay open, and a command echoed after the break proves it did. The
    in-test server keeps its session after ``BRK``, so it breaks at ``login:``.

    An older agent without the ``telnetCommands`` capability shows no row; that
    needs an agent build without the capability, which the harness does not
    deploy, so the frontend gating tests cover it (``sendBreak.test.ts``,
    ``TerminalToolbarMore.test.tsx``).
    """

    target: AgentTelnetTarget

    def reset_before_rerun(self) -> None:
        self.driver.close_menus()

    def _markers(self, tab_id: str) -> int:
        return self.driver.read_terminal(tab_id, join_full_width_rows=True).count(BREAK_MARKER)

    def _wait_tail(self, tab_id: str, suffix: str, what: str) -> None:
        """Wait until the terminal's last non-blank text ends with ``suffix``."""
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith(suffix),
            timeout=45.0,
            what=what,
        )

    def _log_in_to_container(self, tab_id: str) -> None:
        """Log in on the Docker target and wait for bash's prompt (#10032)."""
        self.driver.terminal_input(f"{TELNET_CONTAINER_USER}\r", tab_id=tab_id)
        self._wait_tail(tab_id, "Password:", "the telnet password prompt on the agent-hosted tab")
        self.driver.terminal_input(f"{TELNET_CONTAINER_PASSWORD}\r", tab_id=tab_id)
        # bash's prompt ends in "~$ " (``testuser@<container>:~$``).
        self._wait_tail(tab_id, "$", "the container's shell prompt on the agent-hosted tab")

    def test_agent_hosted_send_break_from_menu_sends_iac_brk(self):
        target = self.target
        self.close_all_tabs()
        agent = self._connected_agent()
        # The row is offered only while the agent advertises the capability.
        self.wait(
            lambda: ((self.find_agent(agent["name"]) or {}).get("capabilities") or {}).get(
                "telnetCommands"
            )
            is True,
            what="the agent to advertise the telnetCommands capability (#9568, #9570)",
        )
        definition = self.create_agent_definition(
            agent["name"],
            unique_name("agent-telnet-break"),
            session_type="telnet",
            fields={"host": target.host, "port": str(target.port)},
        )
        before_sessions = len(target.server.sessions) if target.server else 0
        before_tabs = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before_tabs, what="the agent telnet tab")
        tab_id = self.wait(lambda: self.active_tab(), what="the active agent telnet tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            timeout=45.0,
            what="the agent telnet tab to report connected",
        )
        # The login prompt: the server has negotiated and reads the client.
        self._wait_tail(tab_id, "login:", "the telnet login prompt on the agent-hosted tab")
        session: Optional[TelnetSession] = None
        if target.server is not None:
            srv = target.server
            self.wait(lambda: len(srv.sessions) > before_sessions, what="the server-side session")
            session = srv.sessions[before_sessions]
            assert session.breaks == 0, f"a break before Send break: {session.simple_commands}"
        else:
            # The container's login exits on the BRK's SIGQUIT; bash does not.
            self._log_in_to_container(tab_id)

        markers = self._markers(tab_id)
        self.invoke_terminal_toolbar_action(TELNET_BREAK_ROW)

        if session is not None:
            self.wait(
                lambda: session.breaks > 0,
                timeout=15.0,
                what="the telnet server to receive IAC BRK (FF F3) from the agent",
            )
        self.wait(
            lambda: self._markers(tab_id) > markers,
            timeout=15.0,
            what=f"the {BREAK_MARKER!r} scrollback marker on the agent-hosted tab",
        )
        assert self._markers(tab_id) == markers + 1, "Send break left more than one marker"
        if session is not None:
            assert session.breaks == 1, (
                f"the agent sent {session.breaks} breaks, not one: {session.simple_commands}"
            )
        assert self.terminal_session_status(tab_id) == "connected", (
            "the agent-hosted telnet session ended after Send break"
        )
        if session is None:
            # The container's server bytes are unreadable: a command echoed after
            # the break proves the shell and the connection outlived it. Split
            # the marker so only the echoed output can satisfy the wait.
            marker = "TH_TELNET_AFTER_BREAK_10032"
            head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
            self.driver.terminal_input(f"echo {head}''{tail}\r", tab_id=tab_id)
            self.wait_for_output(marker, tab_id=tab_id, timeout=45.0)
            assert self.terminal_session_status(tab_id) == "connected", (
                "the agent-hosted telnet session ended after Send break"
            )


#: The terminal toolbar's "…" menu row for a telnet tab's Are you there (#9570,
#: ``TelnetMenuItems`` with the ``terminal-view`` prefix).
TELNET_AYT_ROW = "terminal-view-telnet-are-you-there"
#: The palette row of a telnet tab's Are you there.
PALETTE_ARE_YOU_THERE = "command-palette-item-command:telnet-are-you-there"
#: The scrollback marker ("— are you there sent 12:04:31 —", ``telnetAyt.marker``
#: in ``app/src/i18n/catalog.ts``), without the time.
AYT_MARKER = "are you there sent"


def _count_in_scrollback(driver, tab_id: str, text: str) -> int:
    return driver.read_terminal(tab_id, join_full_width_rows=True).count(text)


@pytest.mark.skipif(
    sys.platform.startswith("win"), reason="the in-test telnet server needs a POSIX pty"
)
@pytest.mark.usefixtures("telnet_drop_server")
class TestTelnetAreYouThere(LayoutUi, TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """TELNET-09: Are you there on a telnet tab sends ``IAC AYT`` to the server (#9596).

    The in-test server records every two-byte telnet command its client sends
    (:attr:`TelnetSession.simple_commands`): a recorded ``AYT`` means the bytes
    ``FF F6`` reached it, and it answers ``[Yes]`` the way a live server does.
    Both entry points of #9570 are driven, the terminal toolbar's "…" menu and
    the command palette. Each sends exactly one ``IAC AYT``, leaves one
    "— are you there sent … —" marker and one ``[Yes]`` in the scrollback, and
    keeps the session open.
    """

    server: TelnetServer

    def reset_before_rerun(self) -> None:
        self.close_command_palette()
        self.driver.close_menus()

    def _assert_one_more_ayt(
        self, session: TelnetSession, tab_id: str, ayts: int, markers: int, answers: int, via: str
    ) -> None:
        """One more ``IAC AYT`` at the server, one more marker and answer in the scrollback."""
        self.wait(
            lambda: session.ayts > ayts,
            timeout=15.0,
            what=f"the telnet server to receive IAC AYT (FF F6) from the {via}",
        )
        self.wait(
            lambda: _count_in_scrollback(self.driver, tab_id, AYT_MARKER) > markers,
            timeout=15.0,
            what=f"the {AYT_MARKER!r} scrollback marker after the {via}",
        )
        self.wait(
            lambda: _count_in_scrollback(self.driver, tab_id, AYT_ANSWER) > answers,
            timeout=15.0,
            what=f"the server's {AYT_ANSWER!r} answer after the {via}",
        )
        assert session.ayts == ayts + 1, (
            f"the {via} sent {session.ayts - ayts} Are You There, not one: "
            f"{session.simple_commands}"
        )
        assert session.breaks == 0, f"the {via} sent a break: {session.simple_commands}"
        assert self.terminal_session_status(tab_id) == "connected", (
            f"the telnet session ended after Are you there from the {via}"
        )

    def _run_are_you_there_from_palette(self) -> None:
        mac = sys.platform == "darwin"
        self.driver.press_key("p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, "Are you there")
        self.wait(
            lambda: self.driver.exists(PALETTE_ARE_YOU_THERE),
            what="the palette's Are you there command",
        )
        assert self.driver.get_attribute(PALETTE_ARE_YOU_THERE, "aria-disabled") != "true", (
            "the palette's Are you there is unavailable on a telnet tab"
        )
        self.driver.click(PALETTE_ARE_YOU_THERE)
        self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")

    def test_are_you_there_from_menu_and_palette_sends_iac_ayt(self):
        srv = self.server
        self.close_all_tabs()
        sessions_before = len(srv.sessions)

        name = unique_name("telnet-ayt")
        self.create_telnet_connection(name, host="127.0.0.1", port=srv.port, connect=True)
        tab_id = self.wait(lambda: self.find_tab(name), what="the telnet tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            what="the telnet tab to report connected",
        )
        # The login prompt: the server has negotiated and reads the client.
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith("login:"),
            what="the telnet login prompt",
        )
        self.wait(lambda: len(srv.sessions) > sessions_before, what="the server-side session")
        session = srv.sessions[sessions_before]
        assert session.ayts == 0, f"an Are You There before the row: {session.simple_commands}"

        def counts() -> tuple[int, int]:
            return (
                _count_in_scrollback(self.driver, tab_id, AYT_MARKER),
                _count_in_scrollback(self.driver, tab_id, AYT_ANSWER),
            )

        # From the terminal toolbar's "…" menu.
        markers, answers = counts()
        self.invoke_terminal_toolbar_action(TELNET_AYT_ROW)
        self._assert_one_more_ayt(session, tab_id, 0, markers, answers, '"…" menu')

        # From the command palette, on the same (active) telnet tab.
        markers, answers = counts()
        self._run_are_you_there_from_palette()
        self._assert_one_more_ayt(session, tab_id, 1, markers, answers, "command palette")


@pytest.mark.skipif(sys.platform.startswith("win"), reason=AGENT_TELNET_WINDOWS_REASON)
@pytest.mark.usefixtures("remote_agent_fixtures", "agent_telnet_target")
@pytest.mark.native_sshd
class TestAgentTelnetAreYouThere(LayoutUi, AgentTelnetCase, SystemTest):
    """TELNET-10: Are you there on an agent-hosted telnet tab sends ``IAC AYT`` (#9596).

    The agent hosts the telnet session; **Are you there** in the terminal "…"
    menu goes to it as ``connection.telnetCommand`` (#9570) and the agent
    writes ``IAC AYT`` to the telnet server. The scrollback gets one
    "— are you there sent … —" marker, which the app writes only once the
    agent confirms, and the session stays open.

    Where the agent host reaches the in-test server (the macOS native sshd
    lane, see :func:`agent_telnet_target`), its recorded two-byte commands
    prove the bytes ``FF F6`` arrived exactly once, and its ``[Yes]`` answer
    must reach the tab. On the Linux lanes the target is the Docker
    ``telnet-server``, whose received bytes the test cannot read and whose
    answer text depends on the telnetd build, so there the marker is the proof
    the agent sent it.
    """

    target: AgentTelnetTarget

    def reset_before_rerun(self) -> None:
        self.driver.close_menus()

    def test_agent_hosted_are_you_there_from_menu_sends_iac_ayt(self):
        target = self.target
        self.close_all_tabs()
        agent = self._connected_agent()
        # The row is offered only while the agent advertises the capability.
        self.wait(
            lambda: ((self.find_agent(agent["name"]) or {}).get("capabilities") or {}).get(
                "telnetCommands"
            )
            is True,
            what="the agent to advertise the telnetCommands capability (#9568, #9570)",
        )
        definition = self.create_agent_definition(
            agent["name"],
            unique_name("agent-telnet-ayt"),
            session_type="telnet",
            fields={"host": target.host, "port": str(target.port)},
        )
        before_sessions = len(target.server.sessions) if target.server else 0
        before_tabs = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before_tabs, what="the agent telnet tab")
        tab_id = self.wait(lambda: self.active_tab(), what="the active agent telnet tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            timeout=45.0,
            what="the agent telnet tab to report connected",
        )
        # The login prompt: the server has negotiated and reads the client.
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith("login:"),
            timeout=45.0,
            what="the telnet login prompt on the agent-hosted tab",
        )
        session: Optional[TelnetSession] = None
        if target.server is not None:
            srv = target.server
            self.wait(lambda: len(srv.sessions) > before_sessions, what="the server-side session")
            session = srv.sessions[before_sessions]
            assert session.ayts == 0, (
                f"an Are You There before the row: {session.simple_commands}"
            )

        markers = _count_in_scrollback(self.driver, tab_id, AYT_MARKER)
        answers = _count_in_scrollback(self.driver, tab_id, AYT_ANSWER)
        self.invoke_terminal_toolbar_action(TELNET_AYT_ROW)

        if session is not None:
            self.wait(
                lambda: session.ayts > 0,
                timeout=15.0,
                what="the telnet server to receive IAC AYT (FF F6) from the agent",
            )
            self.wait(
                lambda: _count_in_scrollback(self.driver, tab_id, AYT_ANSWER) > answers,
                timeout=15.0,
                what=f"the server's {AYT_ANSWER!r} answer on the agent-hosted tab",
            )
        self.wait(
            lambda: _count_in_scrollback(self.driver, tab_id, AYT_MARKER) > markers,
            timeout=15.0,
            what=f"the {AYT_MARKER!r} scrollback marker on the agent-hosted tab",
        )
        assert _count_in_scrollback(self.driver, tab_id, AYT_MARKER) == markers + 1, (
            "Are you there left more than one marker"
        )
        if session is not None:
            assert session.ayts == 1, (
                f"the agent sent {session.ayts} Are You There, not one: "
                f"{session.simple_commands}"
            )
        assert self.terminal_session_status(tab_id) == "connected", (
            "the agent-hosted telnet session ended after Are you there"
        )
