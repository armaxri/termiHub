"""The agent's Docker, File browser and Monitoring switches on a live agent (#9536).

#9472 makes the remote agent editor's **Docker sessions**, **File browser
(SFTP)** and **System monitoring** switches (its Agent page) take effect for
that agent's sessions. Vitest covers each surface and the agent's dispatch
tests cover its Docker refusal; this suite drives the real app against a
deployed agent (``remote_agent_fixtures``):

* **File browser off**: an agent shell tab's File browser stays closed and says
  "File browsing is turned off for this agent" with the reason line and **Edit
  agent**. Edit agent opens the agent's editor; turning the switch back on
  there opens the browser on the same session.
* **Docker off**: the agent's new connection has no Docker in its Type list,
  and the Type field says why, with **Edit agent**. Turning the switch back on
  through it brings Docker back into the same editor's list.
* **Monitoring off**: an agent shell tab starts no monitoring: no status-bar
  metrics, no monitor for its session. Turning the switch back on starts it
  for the same session.

Every switch goes back on without reconnecting the agent: it stays connected
and the shell tab keeps its session throughout.

On the macOS and Windows lanes the agent runs on the native sshd's host
(#5424, #5511), where all three features exist as well.
"""

from __future__ import annotations

import time
from typing import Any, Optional

import pytest

from termihub_harness import (
    REMOTE_AGENT_PORT,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_USERNAME,
    AgentUi,
    FilesUi,
    MonitoringUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = pytest.mark.integration

#: The agent editor's page that holds the switches (``AGENT_TRANSPORT_CATEGORIES``).
AGENT_PAGE = "settings-nav-agent"
#: Each switch's toggle on that page and the ``AgentSettings`` field it saves.
SWITCHES = {
    "monitoring": ("agent-settings-monitoring-toggle", "enableMonitoring"),
    "fileBrowser": ("agent-settings-file-browser-toggle", "enableFileBrowser"),
    "docker": ("agent-settings-docker-toggle", "enableDocker"),
}
#: The reason line where a feature the agent turned off is reached for
#: (``AGENT_FEATURE_OFF_REASON``) and its action (``EDIT_AGENT_LABEL``).
OFF_REASON = "Turned off in this agent's settings."
EDIT_AGENT = "Edit agent"

#: The File browser's placeholder and its Edit agent action (#9472).
PLACEHOLDER = "file-browser-placeholder"
PLACEHOLDER_EDIT_AGENT = "file-browser-placeholder-edit-agent"
FILE_BROWSER_OFF_TITLE = "File browsing is turned off for this agent"

#: The agent definition editor's Type field and its Docker-off line.
TYPE_SELECT = "connection-editor-type-select"
DOCKER_OFF_NOTE = "connection-editor-agent-docker-off"
DOCKER_OFF_EDIT = "connection-editor-agent-docker-off-edit"
DOCKER_TYPE = "docker"

#: Projection region of the monitoring domain (``SYSTEM_MONITORS_REGION``).
SYSTEM_MONITORS_REGION = "system-monitors"
#: How long a switched-off feature is watched for not starting anyway.
QUIET_SECONDS = 5.0


def switch_value(agent: Optional[dict[str, Any]], field: str) -> bool:
    """A switch's saved state on ``agent``: on unless its settings say ``False``."""
    settings = (agent or {}).get("agentSettings") or {}
    return settings.get(field) is not False


def file_browser_off_problems(*, placeholder: str, edit_label: str) -> list[str]:
    """What is wrong with the File browser of a session whose agent turned it off."""
    problems: list[str] = []
    if FILE_BROWSER_OFF_TITLE not in placeholder:
        problems.append(f"the placeholder does not say {FILE_BROWSER_OFF_TITLE!r}: {placeholder!r}")
    if OFF_REASON not in placeholder:
        problems.append(f"the placeholder does not say {OFF_REASON!r}: {placeholder!r}")
    if edit_label.strip() != EDIT_AGENT:
        problems.append(f"the placeholder's action is not {EDIT_AGENT!r}: {edit_label!r}")
    return problems


def docker_off_problems(*, options: list[str], note: str, edit_label: str) -> list[str]:
    """What is wrong with an agent's new connection while its Docker switch is off."""
    problems: list[str] = []
    if DOCKER_TYPE in options:
        problems.append(f"Docker is still in the Type list: {options}")
    if not options:
        problems.append("the Type list is empty")
    said = f"Docker: {OFF_REASON}"
    if said not in note:
        problems.append(f"the Type field does not say {said!r}: {note!r}")
    if edit_label.strip() != EDIT_AGENT:
        problems.append(f"the Type field's action is not {EDIT_AGENT!r}: {edit_label!r}")
    return problems


# ── app-free grade tests ──────────────────────────────────────────────────
def test_switch_value_reads_missing_settings_as_on():
    assert switch_value(None, "enableDocker")
    assert switch_value({}, "enableDocker")
    assert switch_value({"agentSettings": {"enableDocker": True}}, "enableDocker")
    assert not switch_value({"agentSettings": {"enableDocker": False}}, "enableDocker")


def test_grade_a_closed_file_browser_passes():
    assert file_browser_off_problems(
        placeholder=f"{FILE_BROWSER_OFF_TITLE}{OFF_REASON}Edit agent", edit_label="Edit agent"
    ) == []


def test_grade_a_file_browser_without_the_reason_fails():
    problems = file_browser_off_problems(
        placeholder="File browsing is turned off for this connection", edit_label=""
    )
    assert len(problems) == 3, problems


def test_grade_a_docker_free_type_list_passes():
    assert docker_off_problems(
        options=["local", "ssh"], note=f"Docker: {OFF_REASON} Edit agent", edit_label="Edit agent"
    ) == []


def test_grade_a_type_list_that_still_offers_docker_fails():
    problems = docker_off_problems(options=["local", "docker"], note="", edit_label="")
    assert len(problems) == 3, problems


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.usefixtures("remote_agent_fixtures")
@pytest.mark.native_sshd
class TestAgentFeatureSwitchesLive(
    AgentUi,
    FilesUi,
    MonitoringUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    TerminalUi,
    SystemTest,
):
    """One app; each test connects its own agent and flips one switch."""

    @pytest.fixture(autouse=True)
    def _cleanup_between_tests(self):
        yield
        self.close_agent_setup_if_present()
        self.dismiss_connection_error_if_present()
        self.switch_to_connections_sidebar()
        for agent in self.remote_agents():
            if agent.get("connectionState") not in (None, "disconnected"):
                self.disconnect_agent(agent["name"])
        self.close_all_tabs()

    # ── helpers ─────────────────────────────────────────────────────────────
    def _connected_agent(self, label: str) -> dict[str, Any]:
        name = unique_name(label)
        agent = self.create_deployed_agent(
            name, host=SSH_HOST, port=REMOTE_AGENT_PORT, username=SSH_USERNAME, password=SSH_PASSWORD
        )
        self.connect_agent(name)
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_agent_connected(name)
        return agent

    def _open_agent_editor(self, name: str) -> None:
        """Open the agent's editor from its row's Edit agent."""
        self.agent_menu_action(name, self.CTX_AGENT_EDIT)

    def _set_switch(self, name: str, switch: str, on: bool) -> None:
        """In the agent's open editor: set ``switch`` on its Agent page, save, wait."""
        toggle, field = SWITCHES[switch]
        self.wait(lambda: self.driver.exists(AGENT_PAGE), what="the agent editor's Agent page")
        self.driver.click(AGENT_PAGE)
        self.wait(lambda: self.driver.exists(toggle), what=f"the {switch} switch")
        if switch_value(self.find_agent(name), field) != on:
            self.driver.click(toggle)
        self.driver.click(self.EDITOR_SAVE)
        self.wait(
            lambda: switch_value(self.find_agent(name), field) == on,
            what=f"the agent to save {field}={on}",
        )

    def _open_shell(self, name: str) -> dict[str, Any]:
        """Open a shell tab on the agent; return the tab once its session is live."""
        before = self.tab_count()
        self.new_shell_session(name)
        self.wait(lambda: self.tab_count() > before, what="the agent shell tab")
        self.wait(self.has_terminal, what="the agent shell terminal session")
        return self.wait(
            lambda: (t := self.active_tab()) and t.get("sessionId") and t,
            what="the agent shell tab's session",
        )

    def _assert_still_connected(self, name: str, tab: Optional[dict[str, Any]] = None) -> None:
        """The agent stayed connected, and ``tab`` kept its session."""
        assert self.agent_connection_state(name) == "connected", "the agent reconnected"
        if tab is not None:
            now = next((t for t in self._all_tabs() if t.get("id") == tab["id"]), None)
            assert now is not None, "the shell tab closed"
            assert now.get("sessionId") == tab["sessionId"], f"the shell tab got a new session: {now}"

    def _monitor(self, key: str) -> Optional[dict[str, Any]]:
        """The monitor entry for session ``key``, if any (live or starting)."""
        monitors = self.projection_region_cache(SYSTEM_MONITORS_REGION).get("monitors")
        entry = monitors.get(key) if isinstance(monitors, dict) else None
        return entry if isinstance(entry, dict) else None

    # ── tests ───────────────────────────────────────────────────────────────
    def test_file_browser_off_keeps_the_browser_closed_until_turned_on(self):
        agent = self._connected_agent("agent-switch-files")
        name = agent["name"]
        self._open_agent_editor(name)
        self._set_switch(name, "fileBrowser", False)

        tab = self._open_shell(name)
        self.switch_to_files_sidebar()
        self.wait(
            lambda: FILE_BROWSER_OFF_TITLE in (
                self.driver.get_text(PLACEHOLDER) if self.driver.exists(PLACEHOLDER) else ""
            ),
            what="the File browser to say it is turned off for this agent",
        )
        problems = file_browser_off_problems(
            placeholder=self.driver.get_text(PLACEHOLDER),
            edit_label=self.driver.get_text(PLACEHOLDER_EDIT_AGENT),
        )
        assert not problems, problems
        assert not self.file_browser_path(), "the File browser listed the agent's files"

        # Edit agent opens the agent's editor, where the switch goes back on.
        self.driver.click(PLACEHOLDER_EDIT_AGENT)
        self._set_switch(name, "fileBrowser", True)
        self.switch_to_tab(tab["id"])
        self.switch_to_files_sidebar()
        self.wait(
            lambda: self.file_browser_path() or None,
            timeout=60.0,
            what="the File browser to open on the agent session",
        )
        self._assert_still_connected(name, tab)

    def test_docker_off_leaves_docker_out_of_the_type_list_until_turned_on(self):
        agent = self._connected_agent("agent-switch-docker")
        name = agent["name"]
        self.agent_menu_action(name, self.CTX_NEW_CONNECTION)
        self.wait(lambda: self.driver.exists(TYPE_SELECT), what="the agent connection editor")
        offered = self.wait(
            lambda: self.driver.select_options(TYPE_SELECT) or None,
            what="the agent's session types",
        )
        assert DOCKER_TYPE in offered, f"the agent offers no Docker sessions: {offered}"
        self.close_all_tabs()

        self._open_agent_editor(name)
        self._set_switch(name, "docker", False)

        self.agent_menu_action(name, self.CTX_NEW_CONNECTION)
        self.wait(lambda: self.driver.exists(DOCKER_OFF_NOTE), what="the Type field's Docker line")
        problems = docker_off_problems(
            options=self.driver.select_options(TYPE_SELECT),
            note=self.driver.get_text(DOCKER_OFF_NOTE),
            edit_label=self.driver.get_text(DOCKER_OFF_EDIT),
        )
        assert not problems, problems
        editor_tab = self.active_tab()
        assert editor_tab is not None

        # Edit agent opens the agent's editor beside this one; turning Docker
        # back on there brings it back into this editor's Type list.
        self.driver.click(DOCKER_OFF_EDIT)
        self._set_switch(name, "docker", True)
        self.switch_to_tab(editor_tab["id"])
        self.wait(
            lambda: not self.driver.exists(DOCKER_OFF_NOTE)
            and DOCKER_TYPE in self.driver.select_options(TYPE_SELECT),
            what="Docker back in the Type list",
        )
        self._assert_still_connected(name)

    def test_monitoring_off_starts_no_monitoring_until_turned_on(self):
        agent = self._connected_agent("agent-switch-monitoring")
        name = agent["name"]
        self._open_agent_editor(name)
        self._set_switch(name, "monitoring", False)

        tab = self._open_shell(name)
        key = tab["sessionId"]
        deadline = time.monotonic() + QUIET_SECONDS
        while time.monotonic() < deadline:
            assert not self.monitoring_visible(), "the status bar shows monitoring for the agent tab"
            assert self._monitor(key) is None, f"monitoring started: {self._monitor(key)}"
            time.sleep(0.5)

        # No reason line for monitoring: the switch goes back on in the agent's editor.
        self._open_agent_editor(name)
        self._set_switch(name, "monitoring", True)
        self.switch_to_tab(tab["id"])
        self.wait(
            lambda: (m := self._monitor(key)) is not None and m.get("monitorSessionId"),
            timeout=60.0,
            what="monitoring to start for the agent tab",
        )
        self.wait(self.monitoring_visible, what="the status bar to show monitoring")
        self._assert_still_connected(name, tab)
