"""Remote-agent infrastructure — ported from ``infrastructure/remote-agent.test.js`` (#974).

Covers the remote-agent flows that are exercisable without a fully deployed
agent: creating a remote-agent definition, the connection-error feedback dialog
a failed connect raises (unreachable host, wrong password, host with no agent
binary), and the agent-setup wizard (context menu + arch-detection reaching the
setup form). Drives the real UI through the bridge against the existing
password-SSH container (port 2201) and an unreachable local port. On macOS
(#5424) and Windows (#5449) they run against the native sshd fixture instead.

The original WebdriverIO suite asserted with ``if (await x.isExisting())`` guards,
so its checks passed vacuously when the dialog/menu never appeared; this port
**waits** for each dialog/menu, so the assertions are real.

Divergences from the original, by design:

* **Remote agents are created via the New Remote Agent (+) button**, not a
  "remote" connection-editor type — that type was removed, and the dedicated
  button (in the experimental Remote Agents sidebar group) is the only create
  path now.
* **The "Agent not installed" Setup-Agent button** (old MT-AGENT-02) is not
  asserted: the category the password container (no agent binary) lands in is
  not pinned here (the categorization itself is covered by the
  ``classifyAgentError`` / ``ConnectionErrorDialog`` unit tests). This port
  asserts the real outcome: a failed connect shows its reason row (no dialog
  opens by itself, #6184), and the row's Show error opens the error and it
  dismisses. A host without the agent is no failure but a next step (#6692):
  its row is neutral (``info`` tone), says the agent is not installed (not a
  host-key failure) and offers only Set up agent, with no Show error.
* **The SSH host-key prompt** (#1959) raised by the handshake on the first
  connect to the container is accepted while waiting for the reason row
  (:meth:`AgentUi.wait_connect_failure`). Left unanswered it failed every
  handshake connect with "Unknown server key" and passed these tests vacuously
  until the stalled dialogs stacked into the next test (#4017).
* **MT-AGENT-03/05/06/08** in the old suite only asserted that a selector string
  contained a substring (tautologies); the setup-dialog fields they referenced
  are covered here by :meth:`test_setup_wizard_opens_and_detects`.
* **Cancel an in-progress setup** (MT-AGENT-29, #3686) uploads a large local
  file to the password container, cancels while the setup runs, and asserts the
  partial upload is rolled back: no new ``upload.*/termihub-agent`` in the
  agent's config dir on a POSIX host (the private upload dir of #4287), no
  ``termihub-agent-upload.exe`` in the profile on Windows (#5449).
* **The missing-agent connect** on the native sshd (#5449): its login user is
  also the deployed-agent host there, with an agent at the default path, so
  the agent definition names an absent binary instead.
* **A successful agent connect + child sessions** (old pending describes) needs a
  remote host with the agent binary deployed and is out of scope here — tracked in
  #995 (a deployed-agent Docker fixture).
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import (
    NATIVE_SSH_TARGET,
    AgentUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_PASSWORD_PORT,
    SSH_USERNAME,
    SystemTest,
    TabsUi,
    TerminalUi,
    ssh_server_control,
    unique_name,
)
from termihub_harness.executable_stub import write_host_executable_stub

pytestmark = pytest.mark.integration

#: The host the suite logs in to is a Windows one: the native sshd fixture is
#: the only SSH target of the Windows lanes (#5449).
WINDOWS_HOST = sys.platform == "win32"

#: The Windows setup form's fixed, read-only install path (``WINDOWS_INSTALL_PATH``
#: in ``src/components/Sidebar/AgentSetupDialog.tsx``): detection recognised
#: the Git Bash login as a Windows host.
WINDOWS_INSTALL_PATH = "%LOCALAPPDATA%\\termiHub\\agent\\termihub-agent.exe"

#: An agent path no host has a binary at: the native sshd's user has one at the
#: default path (#5424, #5511), so the missing-agent test names this instead.
ABSENT_AGENT_PATH = "~/.local/bin/termihub-agent-absent"

#: Size of the throwaway "binary" the cancel test uploads — large enough that the
#: SFTP upload is still running when Cancel Setup lands.
CANCEL_UPLOAD_BYTES = 256 * 1024 * 1024

# A localhost port nothing listens on — a connect attempt is refused promptly,
# so the error dialog appears without waiting out a network timeout.
UNREACHABLE_PORT = 19996


@pytest.mark.usefixtures("ssh_fixtures")
class TestRemoteAgent(
    AgentUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    TerminalUi,
    SystemTest,
):
    """One app for the whole suite; each test creates its own uniquely-named agent."""

    @pytest.fixture(autouse=True)
    def _cleanup_between_tests(self):
        yield
        # Close a setup dialog a failed attempt left open (#6880) and any
        # leftover error dialog, then clear the tab slate.
        self.close_agent_setup_if_present()
        self.dismiss_connection_error_if_present()
        self.close_all_tabs()
        self.switch_to_connections_sidebar()

    # ── creation ────────────────────────────────────────────────────────────────
    @pytest.mark.native_sshd
    def test_create_remote_agent(self):
        name = unique_name("agent-create")
        agent = self.create_remote_agent(
            name, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME
        )
        assert agent["name"] == name
        # The agent row renders for the saved id.
        self.wait(
            lambda: self.driver.exists(f"agent-node-{agent['id']}"),
            what="the agent sidebar node",
        )

    # ── a failed connect: the reason row, Details opens the error (#6184) ──────
    @pytest.mark.native_sshd
    def test_unreachable_host_shows_error_dialog(self):
        name = unique_name("agent-unreachable")
        self.create_remote_agent(
            name, host=SSH_HOST, port=UNREACHABLE_PORT, username=SSH_USERNAME
        )
        self.connect_agent(name)
        # Password is requested before the connect attempt; answer it, then the
        # refused connection shows the reason row with no dialog.
        self.handle_password_prompt()
        assert self.wait_connect_failure(name).strip()
        assert not self.connection_error_present(), "a dialog opened by itself (#6184)"
        assert self.open_connect_failure_details(name).strip()
        self.dismiss_connection_error()

    @pytest.mark.native_sshd
    def test_wrong_password_shows_error_dialog(self):
        name = unique_name("agent-auth")
        self.create_remote_agent(
            name, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME
        )
        self.connect_agent(name)
        self.handle_password_prompt("definitely-the-wrong-password")
        # The handshake raises the host-key prompt first; the helper accepts it so
        # the connect reaches auth and fails on the password, not the host key.
        reason = self.wait_connect_failure(name)
        assert "rejected the sign-in" in reason, reason
        title = self.open_connect_failure_details(name)
        assert title.strip() == "Connection failed", self.connection_error_message()
        self.dismiss_connection_error()

    @pytest.mark.native_sshd
    def test_missing_agent_errors_and_close_keeps_agent(self):
        # The password container accepts SSH but has no agent binary, so the
        # connect fails after auth. A host without the agent is a next step,
        # not an error (#6692): the reason row is neutral, says the agent is
        # not installed and offers Set up agent with no Show error; no dialog
        # opens, and the agent stays in the list (disconnected).
        # The native sshd's user is also the deployed-agent host, with an agent
        # at the default path (#5424, #5511): there the definition names an
        # absent binary, so "no agent binary" holds the same way (#5449).
        name = unique_name("agent-missing")
        self.create_remote_agent(
            name,
            host=SSH_HOST,
            port=SSH_PASSWORD_PORT,
            username=SSH_USERNAME,
            agent_path=ABSENT_AGENT_PATH if NATIVE_SSH_TARGET is not None else None,
        )
        self.connect_agent(name)
        self.handle_password_prompt(SSH_PASSWORD)

        reason = self.wait_connect_failure(name)
        # It failed past the handshake (no agent binary), not on an unanswered
        # host-key prompt — which used to make this pass vacuously (#4017).
        assert "not installed" in reason, reason
        assert "server key" not in reason.lower(), reason
        agent_id = self.require_agent(name)["id"]
        tone = self.driver.get_attribute(self.reason_testid(agent_id), "data-state")
        assert tone == "info", f"reason row tone {tone!r}: {reason}"
        assert self.has_failure_step(name, "setup"), reason
        assert not self.has_failure_step(name, "details"), reason
        assert not self.connection_error_present(), "a dialog opened by itself (#6184)"
        assert self.find_agent(name) is not None
        assert self.agent_connection_state(name) != "connected"

    # ── setup wizard ────────────────────────────────────────────────────────────
    @pytest.mark.native_sshd
    def test_setup_wizard_opens_and_detects(self):
        # The setup wizard appears in the agent context menu; opening it connects
        # over SSH to detect the remote architecture, then shows the setup form
        # (target arch, install path, Start Setup). Detection runs against the
        # real password container, so it reaches the "ready" form.
        name = unique_name("agent-setup")
        self.create_remote_agent(
            name, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME
        )
        self.open_agent_setup(name)
        # Detection raises the password prompt first.
        self.handle_password_prompt(SSH_PASSWORD)

        self.wait_setup_ready()
        assert self.driver.exists(self.SETUP_REMOTE_PATH)
        assert self.driver.exists(self.SETUP_ARCH)
        if WINDOWS_HOST:
            # The Git Bash login was detected as a Windows host: the form shows
            # the fixed %LOCALAPPDATA% install path, not the POSIX default.
            assert self.driver.get_value(self.SETUP_REMOTE_PATH) == WINDOWS_INSTALL_PATH
        self.cancel_agent_setup()

    @pytest.mark.native_sshd
    def test_cancel_setup_leaves_no_partial_upload(self, tmp_path):
        # MT-AGENT-29 (#3686): cancelling a running setup aborts it and rolls the
        # partial upload back. The throwaway file is a host executable header
        # (ELF on Linux, PE on Windows) padded with random, incompressible
        # bytes: setup refuses a binary that is not one (#6659, #6880).
        # POSIX hosts upload into a fresh private dir per setup (#4287), so only
        # an upload that was not there before counts; Windows hosts upload to
        # one fixed name in the profile (#5449), which must not exist yet.
        server = ssh_server_control()
        if not server.available:
            pytest.skip("no container runtime to inspect the SSH container")
        before = server.agent_setup_uploads()
        if WINDOWS_HOST and before:
            pytest.skip(f"{sorted(before)} already exists on the SSH host (stale run)")

        binary = tmp_path / "termihub-agent"
        write_host_executable_stub(binary, CANCEL_UPLOAD_BYTES)

        name = unique_name("agent-setup-cancel")
        self.create_remote_agent(
            name, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME
        )
        self.open_agent_setup(name)
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_setup_ready()

        self.start_local_agent_setup(str(binary))
        self.cancel_running_agent_setup()

        # The setup terminal reports the cancellation once the backend stops ...
        self.wait_for_output("Agent setup cancelled.", timeout=120.0)
        # ... and the partial upload has been rolled back.
        self.wait(
            lambda: not (server.agent_setup_uploads() - before),
            what="the partial agent upload to be rolled back",
            timeout=30.0,
        )
