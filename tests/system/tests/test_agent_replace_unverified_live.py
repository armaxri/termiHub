"""Replace an Unverified agent with a verified one, in the real app (#7890).

An agent installed from a local file no termiHub key verified carries the
"Unverified" badge (#7776). Its row menu offers "Replace with verified
agent…", connected or not, and the item opens agent setup on the verified
GitHub download (#7880). This suite installs the agent through the app's own
Setup from a local unsigned test build, the way a user would, then checks the
badge, both menus and the dialog the item opens. It cancels there: the
download needs a published, signed release for this version, which the
fixtures do not serve, so clearing the badge is not covered here (the backend
tests in ``agent_setup_install_path_tests.rs`` cover that a verified install
clears the mark).

Needs the deployed-agent host (the ``remote-agent`` container, or the native
sshd on macOS and Windows), like :mod:`test_remote_agent_live`.
"""

from __future__ import annotations

import pytest

from termihub_harness import (
    AgentUi,
    PasswordPromptUi,
    REMOTE_AGENT_PORT,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_USERNAME,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.fixtures import deployed_agent_path, local_agent_setup_binary

pytestmark = pytest.mark.integration


@pytest.mark.usefixtures("remote_agent_fixtures")
@pytest.mark.native_sshd
class TestReplaceUnverifiedAgentLive(
    AgentUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    SystemTest,
):
    """One app; the test installs its own uniquely-named agent unverified."""

    @pytest.fixture(autouse=True)
    def _cleanup(self):
        yield
        # A dialog left open covers every later click (#7672 cascade).
        self.close_agent_setup_if_present()
        self.dismiss_connection_error_if_present()
        for agent in self.remote_agents():
            if agent.get("connectionState") not in (None, "disconnected"):
                self.disconnect_agent(agent["name"])
        self.close_all_tabs()

    def _install_unverified_agent(self, label: str) -> dict:
        """Create an agent and install it from a local unsigned build via Setup."""
        name = unique_name(label)
        self.create_remote_agent(
            name, host=SSH_HOST, port=REMOTE_AGENT_PORT, username=SSH_USERNAME
        )
        self.deploy_agent_through_setup(
            name,
            binary=str(local_agent_setup_binary()),
            password=SSH_PASSWORD,
            expected_path=deployed_agent_path(),
        )
        self.wait(
            lambda: self.agent_unverified(name),
            timeout=30.0,
            what=f"the app to mark agent {name!r} unverified",
        )
        return self.require_agent(name)

    def _assert_menu_offers_replace(self, name: str, *, sentinel: str) -> None:
        """Open the row menu in the state ``sentinel`` marks and find the item."""
        self.open_agent_menu(name, sentinel=sentinel)
        try:
            assert self.driver.exists(self.CTX_REPLACE_UNVERIFIED), (
                f"the {name!r} menu has no 'Replace with verified agent…'"
            )
        finally:
            self.dismiss_context_menu()

    def test_replace_opens_setup_on_the_verified_download(self):
        agent = self._install_unverified_agent("agent-replace-unverified")
        name = agent["name"]
        self.wait(
            lambda: self.driver.exists(self.unverified_badge_testid(agent["id"])),
            what="the Unverified badge on the agent row",
        )

        # Disconnected: the menu offers Connect, Set up agent… and Replace.
        self.wait(
            lambda: self.agent_connection_state(name) in (None, "disconnected"),
            what=f"agent {name!r} to be disconnected after setup",
        )
        self._assert_menu_offers_replace(name, sentinel=self.CTX_CONNECT)

        # Connected: the menu offers Disconnect, the session actions and Replace.
        self.connect_agent(name)
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_agent_connected(name)
        self._assert_menu_offers_replace(name, sentinel=self.CTX_DISCONNECT)

        # The item opens the setup dialog to replace the agent, on the GitHub
        # download. Cancel there: nothing is downloaded.
        self.agent_menu_action(name, self.CTX_REPLACE_UNVERIFIED, sentinel=self.CTX_DISCONNECT)
        self.wait_setup_form(SSH_PASSWORD)
        assert self.driver.exists(self.SETUP_REPLACE_DESCRIPTION)
        self.wait(
            lambda: self.driver.get_attribute(self.SETUP_SOURCE_GITHUB, "data-state")
            == "checked",
            what="the verified GitHub download to be the selected source",
        )
        assert self.driver.get_attribute(self.SETUP_SOURCE_LOCAL, "data-state") != "checked"
        self.cancel_agent_setup()
        # Cancelling changes nothing: the agent is still marked unverified.
        assert self.agent_unverified(name)
