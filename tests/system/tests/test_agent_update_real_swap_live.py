"""Full-app deferred agent update with a REAL binary swap (#4083, the #1352 journey).

``test_agent_update_apply_now_live.py`` drives Apply Now → *deferred* against the
armed ``remote-agent-pending-update`` container, but that agent can never apply:
its staged path does not exist. This suite closes the chain end to end against
``remote-agent-update-swap`` (compose profile ``agent``, port 2218):

    banner → Apply Now while busy (deferred) → close the last tab
           → the agent really swaps its binary and re-execs
           → reconnect → version badge + the persistent session re-attached

## How a release-built agent can apply a test-staged update

The container agent is a release musl build with ``--features test-hooks``. The
image's ``update-swap`` target stages a copy of that agent with a trailer
appended (different bytes and SHA-256, still a launchable agent), signs it the
way release CI does but with the committed TEST-ONLY key
(``crates/agent/keys/test-only/``), and arms the env hook with the staged path and
digest. Only a ``test-hooks`` agent trusts that key; the apply runs the unchanged
production confinement, digest and signature
gates. Shipped agents never embed the key (CI:
``scripts/internal/assert-no-test-signing-key.sh``).

## Why two agent connections

A worker counts its own sessions as busy, and a persistent session it holds (or
recovered unattached) keeps it busy, so an agent holding a persistent session
never applies. Exactly as ``crates/agent/tests/self_update_integration.rs::
idle_auto_apply_keeps_the_hosts_persistent_sessions`` does at the agent level,
one connection (the *holder*) owns the persistent session and another (the
*applier*) owns the busy shell whose tab is the last one closed. The applier
connects first, so its startup recovery has no orphan to count. The holder
disconnects before the last tab closes, leaving its session running in its
daemon, free for the reconnect to re-attach.

## Version evidence

Both builds are the same ``CARGO_PKG_VERSION`` (a second, differently versioned
musl build is out of reach for a fixture), so the swap is asserted
**structurally**: the installed binary's SHA-256 becomes the staged one, the
applied ``pending_update`` is gone from ``state.json``, and the reconnected agent
— now running the swapped bytes — answers and renders its version badge.
"""

from __future__ import annotations

import json

import pytest

from termihub_harness import (
    REMOTE_AGENT_PENDING_VERSION,
    REMOTE_AGENT_UPDATE_SWAP_PORT,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_USERNAME,
    AgentUi,
    AgentSwapHost,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.shell import ShellCommands

pytestmark = pytest.mark.integration

# The installed agent, the staged signed update (inside the agent's own
# ``<config>/updates`` staging root, so confinement accepts it) and the
# agent's ``state.json`` are paths on the fixture's :class:`AgentSwapHost`: the
# ``update-swap`` container, or the native ``swap`` variant on macOS (#5444).


def _pending_update(host: AgentSwapHost) -> object:
    """``update.pending_update`` from the agent's ``state.json`` (``None`` if absent)."""
    raw = host.read_text(host.agent_state)
    return (json.loads(raw).get("update") or {}).get("pending_update")


@pytest.mark.usefixtures("remote_agent_update_swap_fixtures")
@pytest.mark.native_sshd(platforms=("darwin",))
class TestAgentUpdateRealSwapLive(
    AgentUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    TerminalUi,
    SystemTest,
):
    """Apply Now → last tab closed → real swap → reconnect, against the swap container."""

    @pytest.fixture(autouse=True)
    def _cleanup_between_tests(self):
        yield
        self.dismiss_connection_error_if_present()
        for agent in self.remote_agents():
            if agent.get("connectionState") not in (None, "disconnected"):
                self.disconnect_agent(agent["name"])
        self.close_all_tabs()
        self.switch_to_connections_sidebar()

    def _create_and_connect(self, label: str) -> dict:
        """Create a password-auth agent against the swap container and connect it."""
        agent = self.create_remote_agent(
            unique_name(label),
            host=SSH_HOST,
            port=REMOTE_AGENT_UPDATE_SWAP_PORT,
            username=SSH_USERNAME,
        )
        self._connect(agent["name"])
        return agent

    def _connect(self, name: str) -> None:
        self.connect_agent(name)
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_agent_connected(name)

    def _disconnect(self, name: str) -> None:
        if self.agent_connection_state(name) not in (None, "disconnected"):
            self.disconnect_agent(name)
        self.wait(
            lambda: self.agent_connection_state(name) == "disconnected",
            what=f"agent {name!r} to disconnect",
        )

    def _agent_version(self, name: str) -> str:
        """The connected agent's reported version, once the region carries it.

        ``connectionState`` and ``capabilities`` reach the agents region on two
        separate paths: the backend's ``connected`` event drives the state, and
        the connect call's result is mirrored as ``agent.setCapabilities`` only
        after it resolves. So ``wait_agent_connected`` can return a moment before
        the capabilities land — wait for the version instead of reading it once
        (#4526).
        """

        def version() -> str | None:
            capabilities = (self.find_agent(name) or {}).get("capabilities") or {}
            return capabilities.get("agentVersion")

        return self.wait(version, what=f"connected agent {name!r} to report its agentVersion")

    def test_apply_now_then_last_tab_close_really_swaps_and_reattaches(
        self, remote_agent_update_swap_fixtures: AgentSwapHost
    ):
        host = remote_agent_update_swap_fixtures
        installed_before = host.sha256(host.installed_agent)
        staged = host.sha256(host.staged_agent)
        assert staged != installed_before, (
            "the staged update must differ from the installed agent — the image stages "
            "a trailer-appended copy, so equal digests mean the container was already "
            "swapped (it must be recreated per test attempt, #4092)"
        )

        # The applier connects first (see the module docstring), then the holder
        # starts the persistent session that must survive the swap.
        applier = self._create_and_connect("swap-applier")
        holder = self._create_and_connect("swap-holder")
        version_before = self._agent_version(holder["name"])
        # The armed hook announces its staged update on every attach, and the
        # desktop replays that handshake-window notice (#1660) — so the holder's
        # banner is up before the swap. Dismiss it now: a *fresh* announcement
        # re-arms a dismissed banner, so after the swap a still-dismissed holder
        # proves the reconnected agent announced nothing (#4092 — the pre-swap
        # record otherwise lingers in the store and reads as a stale banner).
        self.wait_agent_update_banner(holder["id"])
        self.dismiss_agent_update_banner(holder["id"])
        definition = self.create_agent_definition(
            holder["name"], unique_name("swap-persist"), persistent=True
        )
        self.start_persistent_session(definition["id"])
        self.wait_persistent_running(holder["id"], definition["id"])
        # Something in its history to look for after the swap. The typed line
        # does not hold the printed text, so one print is one occurrence.
        history = f"{unique_name('swap-history')}-42"
        before = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before, what="the persistent tab before the swap")
        self.wait(self.has_terminal, what="the persistent session before the swap")
        self.run_command(f"echo {history.removesuffix('42')}$((40+2))")
        assert self.wait_for_output(history).count(history) == 1
        self.close_all_tabs()

        # Busy applier: a live shell session holds up an immediate apply. A tab
        # still connecting is already a readable terminal, so has_terminal alone
        # raced the agent's create (#7961): wait for the shell to answer, which
        # it does only once the agent runs the session.
        before = self.tab_count()
        self.new_shell_session(applier["name"])
        self.wait(lambda: self.tab_count() > before, what="the applier's shell tab")
        self.wait(self.has_terminal, what="the applier's shell tab to show a terminal")
        live = unique_name("swap-applier-live")
        self.run_command(ShellCommands.portable_echo_marker(live))
        self.wait_for_output(live)

        # Banner → Apply Now → deferred. The hook's on-attach announcement already
        # raised it; it is re-announced through the real listener (as in
        # test_agent_update_apply_now_live.py) so this step does not hinge on it.
        self.announce_agent_update(applier["id"], available_version=REMOTE_AGENT_PENDING_VERSION)
        self.wait_agent_update_banner(applier["id"])
        self.apply_agent_update_now(applier["id"])
        # Deferred: the strip turns into the waiting note (#7126).
        self.wait_agent_update_waiting(applier["id"])
        # The update waits: the busy shell still answers after the request.
        still = unique_name("swap-applier-still")
        self.run_command(ShellCommands.portable_echo_marker(still))
        self.wait_for_output(still)
        assert host.sha256(host.installed_agent) == installed_before, (
            "a deferred update must not swap while a session is busy"
        )

        # The holder lets go of its persistent session (it keeps running in its
        # daemon), then the applier's last tab closes: the applier goes idle and
        # applies the signed update for real.
        self._disconnect(holder["name"])
        self.close_all_tabs()
        self.wait(
            lambda: host.sha256(host.installed_agent) == staged,
            what="the agent to swap the staged binary in on the last tab close",
            timeout=60.0,
        )

        # Reconnect onto the swapped binary. The applier's old transport was
        # re-execed underneath the desktop, so it is reconnected fresh too.
        self._disconnect(applier["name"])
        self._connect(holder["name"])

        # The swapped agent answers and reports its version; it is the same build
        # version (see the module docstring), now running the staged bytes. An
        # up-to-date agent shows its version in the header tooltip, not as a
        # badge on the row (#5770). That is the shared tooltip since #6466 (no
        # native `title`); its lines are the description of the header's row
        # button (#8251).
        header = f"agent-row-{holder['id']}"
        self.wait(
            lambda: f"Agent version {version_before}" in self.row_tooltip(header),
            what="the agent version in the header tooltip",
        )
        assert self._agent_version(holder["name"]) == version_before
        # The applied update is consumed: nothing pending, no banner, and the
        # armed hook stands down instead of re-staging the installed binary — it
        # announced nothing on the reconnect, or the dismissed banner would be
        # re-armed (see the dismissal after the holder's first connect).
        assert _pending_update(host) is None
        assert self.agent_update_dismissed(holder["id"]), (
            "the swapped agent must not re-announce the applied update on attach"
        )
        assert not self.agent_update_banner_present(holder["id"])

        # The persistent session survived the swap and is re-attached.
        self.wait(
            lambda: any(
                s.get("definitionId") == definition["id"]
                for s in self.agent_sessions(holder["id"])
            ),
            what="the persistent session to be re-listed after the swap",
        )
        self.wait_persistent_running(holder["id"], definition["id"])
        before = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before, what="the re-attached persistent tab")
        self.wait(self.has_terminal, what="the re-attached persistent session")
        marker = unique_name("swap-survivor")
        self.run_command(ShellCommands.portable_echo_marker(marker))
        # The answer to input typed right after the re-attach is shown, and the
        # history above it once: neither lost nor repainted twice (#5990).
        text = self.wait_for_output(marker)
        assert marker in text
        assert text.count(history) == 1, f"the history is shown {text.count(history)} times:\n{text}"
