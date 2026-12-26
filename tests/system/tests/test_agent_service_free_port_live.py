"""Use <port> on a service whose port is taken on its agent (#9051, #9083).

When a file server or a local tunnel hosted on an agent cannot start because
its listen port is taken on the agent's machine, the agent finds a free port
there and the row offers **Use <port>** beside **Change the port**. Pressing
it saves the service with that port and starts it again on the same agent.

The Rust and vitest suites cover each layer: the agent's dispatch test with a
bound listener, the desktop server and tunnel managers over a scripted agent,
and the row model and sidebar. This suite drives the whole chain against the
deployed-agent container (``remote_agent_fixtures``):

1. A listener the harness starts in the agent container holds a port there.
2. A file server on the agent set to that port fails to start. Its row reads
   "Port N is already in use on <agent>." and offers "Use M" (M > N, the port
   the agent found free) and "Change the port".
3. "Use M" saves the server with port M. It stays on the agent, runs, and the
   agent container listens on M.
4. The same for a local tunnel on the agent whose listen port is taken. The
   agent opens its SSH session to the container's own sshd, with the fixture
   key copied into the container and the container's host keys in its
   system-wide ``known_hosts`` (a headless agent trusts only those, #1969).

The holder is the deployed agent binary in ``--listen`` mode on the port, run
as root with a scratch ``HOME``, so it shares nothing with the test user's
agent. Everything the suite adds to the container is removed afterwards.

Linux only in practice: on the macOS and Windows native sshd the agent host is
this computer, which the suite does not set up (its own skip reason).
"""

from __future__ import annotations

import random
from typing import Any, Iterator, Optional

import pytest

from termihub_harness import (
    NATIVE_SSH_TARGET,
    REMOTE_AGENT_PORT,
    REMOTE_AGENT_SERVICE,
    SSH_HOST,
    SSH_KEY_PATH,
    SSH_PASSWORD,
    SSH_USERNAME,
    AgentUi,
    ComposeFixtureFailed,
    ConnectionsUi,
    ContainerRuntimeUnavailable,
    EmbeddedServicesUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    ssh_server_control,
    unique_name,
)
from termihub_harness.fixtures import CONTAINER_SSH_HOME

pytestmark = pytest.mark.category("embedded_services")

#: Why the suite does not run on the native sshd fixture.
SAME_HOST_REASON = (
    "the native sshd's agent host is this computer: the agent free-port suite "
    "holds its port in the agent container"
)

#: The deployed agent in the container; it also holds the taken port.
AGENT_BINARY = f"{CONTAINER_SSH_HOME}/.local/bin/termihub-agent"
#: The fixture key, copied into the container for the agent's own SSH session.
AGENT_KEY = f"{CONTAINER_SSH_HOME}/.ssh/termihub-9083-ed25519"
#: Marks the ``known_hosts`` lines this suite adds, to remove them again.
KNOWN_HOSTS_MARK = "termihub-9083"
SYSTEM_KNOWN_HOSTS = "/etc/ssh/ssh_known_hosts"
#: The row's next steps (``serviceRowTestIds.ts``): the reason line's buttons.
USE_PORT = "usePort"
CHANGE_PORT = "edit"
#: The prompt Stop raises while someone is connected (#6068).
STOP_CONFIRM = "confirm-service-lifecycle-confirm"

#: Start a listener on 127.0.0.1:$1 that outlives the exec; print its PID.
HOLD_SCRIPT = (
    'd=$(mktemp -d /tmp/termihub-9083.XXXXXX) || exit 1; '
    'HOME="$d" setsid "$2" --listen "127.0.0.1:$1" >"$d/holder.log" 2>&1 </dev/null & '
    'echo "$! $d"'
)
#: Stop the holder $1 and remove its scratch home $2.
UNHOLD_SCRIPT = 'kill "$1" 2>/dev/null; rm -rf -- "$2"; true'
#: Exit 0 when something accepts on 127.0.0.1:$1 in the container.
LISTENS_SCRIPT = "exec bash -c 'exec 3<>/dev/tcp/127.0.0.1/$0' \"$1\" 2>/dev/null"
#: Trust the container's own host keys for 127.0.0.1 system-wide.
TRUST_SCRIPT = (
    "for f in /etc/ssh/ssh_host_*_key.pub; do "
    'set -- $(cat "$f"); printf "127.0.0.1 %s %s ' + KNOWN_HOSTS_MARK + '\\n" "$1" "$2"; '
    "done >> " + SYSTEM_KNOWN_HOSTS
)
UNTRUST_SCRIPT = (
    f"[ -f {SYSTEM_KNOWN_HOSTS} ] && sed -i '/ {KNOWN_HOSTS_MARK}$/d' {SYSTEM_KNOWN_HOSTS}; true"
)


def offer_problems(
    *,
    reason: str,
    steps: dict[str, str],
    taken: int,
    agent: str,
    free_port: Optional[int],
) -> list[str]:
    """What is wrong with a row whose port ``taken`` is taken on ``agent``.

    ``reason`` is the row's reason line, ``steps`` maps its step ids to their
    labels and ``free_port`` is the port the backend reported free there.
    """
    problems: list[str] = []
    said = f"Port {taken} is already in use on {agent}."
    if said not in reason:
        problems.append(f"the row does not say {said!r}: {reason!r}")
    if free_port is None or free_port <= taken:
        problems.append(f"no free port above {taken} reported: {free_port!r}")
    elif steps.get(USE_PORT) != f"Use {free_port}":
        problems.append(f"no 'Use {free_port}' among the row's steps: {steps}")
    if steps.get(CHANGE_PORT) != "Change the port":
        problems.append(f"no 'Change the port' among the row's steps: {steps}")
    return problems


def on_agent(config: dict[str, Any], agent_id: str) -> bool:
    """Whether a saved service runs on agent ``agent_id``."""
    host = config.get("host") or {}
    return host.get("kind") == "agent" and host.get("agentId") == agent_id


# ── app-free grade tests ──────────────────────────────────────────────────
def test_grade_an_offered_port_passes():
    assert offer_problems(
        reason="Port 30000 is already in use on edge.",
        steps={USE_PORT: "Use 30001", CHANGE_PORT: "Change the port"},
        taken=30000,
        agent="edge",
        free_port=30001,
    ) == []


def test_grade_a_row_without_the_offer_fails():
    problems = offer_problems(
        reason="Port 30000 is already in use on this computer.",
        steps={CHANGE_PORT: "Change the port"},
        taken=30000,
        agent="edge",
        free_port=None,
    )
    assert len(problems) == 2, problems


def test_grade_an_offer_of_another_port_fails():
    problems = offer_problems(
        reason="Port 30000 is already in use on edge.",
        steps={USE_PORT: "Use 30005"},
        taken=30000,
        agent="edge",
        free_port=30001,
    )
    assert problems == [
        "no 'Use 30001' among the row's steps: {'usePort': 'Use 30005'}",
        "no 'Change the port' among the row's steps: {'usePort': 'Use 30005'}",
    ]


def test_on_agent_reads_the_saved_host():
    assert on_agent({"host": {"kind": "agent", "agentId": "a1"}}, "a1")
    assert not on_agent({"host": {"kind": "thisComputer"}}, "a1")
    assert not on_agent({}, "a1")


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.integration
@pytest.mark.skipif(NATIVE_SSH_TARGET is not None, reason=SAME_HOST_REASON)
@pytest.mark.usefixtures("remote_agent_fixtures")
class TestAgentServiceFreePortLive(
    EmbeddedServicesUi,
    AgentUi,
    ConnectionsUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    SystemTest,
):
    """One app; each test connects its own agent and holds its own port."""

    request_timeout = 90.0

    @pytest.fixture(autouse=True)
    def _agent_host(self) -> Iterator[None]:
        """Exec access to the agent container; undoes what a test set up there."""
        self.host = ssh_server_control(REMOTE_AGENT_SERVICE)
        if not self.host.available:
            pytest.skip("no container runtime to hold a port in the agent container")
        self.holders: list[tuple[str, str]] = []
        self.stops: list[str] = []
        self.trusted = False
        yield
        for testid in self.stops:
            self._stop(testid)
        for pid, home in self.holders:
            self._quietly(UNHOLD_SCRIPT, pid, home)
        if self.trusted:
            self._quietly(UNTRUST_SCRIPT)
            self._quietly('rm -f -- "$1"', AGENT_KEY)
        self.dismiss_connection_error_if_present()
        self.switch_to_connections_sidebar()
        for agent in self.remote_agents():
            if agent.get("connectionState") not in (None, "disconnected"):
                self.disconnect_agent(agent["name"])
        self.close_all_tabs()

    # ── the agent container ─────────────────────────────────────────────────
    def _quietly(self, script: str, *args: str) -> None:
        try:
            self.host.run_sh(script, *args)
        except (ContainerRuntimeUnavailable, ComposeFixtureFailed):
            pass

    def _listens(self, port: int) -> bool:
        """Whether something accepts on ``port`` in the agent container."""
        try:
            self.host.run_sh(LISTENS_SCRIPT, str(port))
        except (ContainerRuntimeUnavailable, ComposeFixtureFailed):
            return False
        return True

    def _hold_port(self) -> int:
        """Hold a free port in the agent container; return it."""
        port = next(
            p for p in (random.randint(20000, 40000) for _ in range(50)) if not self._listens(p)
        )
        pid, home = self.host.run_sh(HOLD_SCRIPT, str(port), AGENT_BINARY).decode().split()
        self.holders.append((pid, home))
        self.wait(lambda: self._listens(port), what=f"the holder to listen on {port}")
        return port

    def _trust_own_sshd(self) -> None:
        """Let the agent sign in to its own host's sshd with the fixture key."""
        self.trusted = True
        self.host.write_file(AGENT_KEY, SSH_KEY_PATH.read_text(encoding="utf-8"), user=SSH_USERNAME)
        self.host.run_sh('chmod 600 "$1"', AGENT_KEY, user=SSH_USERNAME)
        self.host.run_sh(UNTRUST_SCRIPT + "; " + TRUST_SCRIPT)

    # ── the app ─────────────────────────────────────────────────────────────
    def _agent(self) -> dict[str, Any]:
        agent = self.create_deployed_agent(
            unique_name("agent-free-port"),
            host=SSH_HOST,
            port=REMOTE_AGENT_PORT,
            username=SSH_USERNAME,
            password=SSH_PASSWORD,
        )
        self.connect_agent(agent["name"])
        self.handle_password_prompt(SSH_PASSWORD)
        self.wait_agent_connected(agent["name"])
        return agent

    def _stop(self, testid: str) -> None:
        """Stop a service a test started, so its port is free for the next suite."""
        try:
            if self.driver.exists(testid):
                self.open_services_sidebar()
                self.driver.click(testid)
                if self.driver.exists(STOP_CONFIRM):
                    self.driver.click(STOP_CONFIRM)
        except Exception:  # noqa: BLE001 - best effort; disconnecting the agent follows
            pass

    def _reason(self, kind: str, sid: str) -> tuple[str, dict[str, str]]:
        """The row's reason line and its steps (id → label)."""
        reason = self.driver.get_text(f"{kind}-reason-line-{sid}")
        steps = {
            step: self.driver.get_text(f"{kind}-reason-step-{step}-{sid}")
            for step in (USE_PORT, CHANGE_PORT, "retry")
            if self.driver.exists(f"{kind}-reason-step-{step}-{sid}")
        }
        return reason, steps

    def _server_state(self, sid: str) -> dict[str, Any]:
        return (self.driver.get_state("embeddedServerStates") or {}).get(sid) or {}

    def _tunnel_state(self, tid: str) -> dict[str, Any]:
        return (self.driver.get_state("tunnelStates") or {}).get(tid) or {}

    def _tunnel(self, tid: str) -> Optional[dict[str, Any]]:
        return next((t for t in self.driver.get_state("tunnels") or [] if t.get("id") == tid), None)

    def _offered(self, kind: str, sid: str, state: dict[str, Any], taken: int, agent: str) -> int:
        """Check the row's offer for its taken port; return the port offered."""
        self.wait(
            lambda: self.driver.exists(f"{kind}-reason-step-{USE_PORT}-{sid}"),
            what=f"'Use <port>' on the {kind}'s row",
        )
        reason, steps = self._reason(kind, sid)
        free_port = state.get("freePort")
        problems = offer_problems(
            reason=reason, steps=steps, taken=taken, agent=agent, free_port=free_port
        )
        assert not problems, problems
        assert not self._listens(free_port), f"port {free_port} is not free on the agent"
        return free_port

    # ── tests ───────────────────────────────────────────────────────────────
    def test_a_file_server_uses_the_port_its_agent_found_free(self):
        agent = self._agent()
        taken = self._hold_port()
        name = unique_name("agent-free-port-files")
        self.open_new_editor("http")
        self.fill_editor(name, root="/tmp", port=taken)
        self.driver.select("server-dialog-runloc", f"agent:{agent['id']}")
        self.driver.click(self.DIALOG_SAVE)
        sid = self.require_server(name)["id"]
        self.stops.append(f"server-stop-{sid}")
        assert on_agent(self.require_server(name), agent["id"])

        self.open_services_sidebar()
        self.driver.click(f"server-start-{sid}")
        state = self.wait(
            lambda: (s := self._server_state(sid)).get("status") == "error" and s,
            timeout=60.0,
            what="the start on a taken port to fail",
        )
        free_port = self._offered("server", sid, state, taken, agent["name"])

        self.driver.click(f"server-reason-step-{USE_PORT}-{sid}")
        self.wait(
            lambda: (s := self.find_server(name)) and s.get("port") == free_port,
            what=f"the server saved with port {free_port}",
        )
        self.wait(
            lambda: self.server_running(sid),
            timeout=60.0,
            what=f"the server to run on port {free_port}",
        )
        saved = self.require_server(name)
        assert saved["port"] == free_port, saved
        assert on_agent(saved, agent["id"]), f"the server left its agent: {saved}"
        self.wait(lambda: self._listens(free_port), what=f"the agent to listen on {free_port}")

    def test_a_local_tunnel_uses_the_port_its_agent_found_free(self):
        agent = self._agent()
        self._trust_own_sshd()
        connection = unique_name("agent-free-port-ssh")
        self.switch_to_connections_sidebar()
        # The agent connects: to its own host's sshd, with a key on its host.
        self.create_ssh_connection(
            connection,
            host="127.0.0.1",
            port=22,
            username=SSH_USERNAME,
            auth_method="key",
            key_path=AGENT_KEY,
            connect=False,
        )
        self.wait(lambda: self.find_connection(connection), what="the SSH connection")
        taken = self._hold_port()

        name = unique_name("agent-free-port-tunnel")
        self.open_services_sidebar()
        self.choose_new_service("tunnel-local")
        self.wait(lambda: self.driver.exists("tunnel-editor-name"), what="the tunnel editor")
        self.driver.type("tunnel-editor-name", name)
        self.driver.select("tunnel-editor-ssh-connection", connection)
        self.driver.select("tunnel-editor-host", f"agent:{agent['id']}")
        self.driver.type("tunnel-editor-remote-host", "127.0.0.1")
        self.driver.type("tunnel-editor-remote-port", "22")
        self.driver.type("tunnel-editor-local-port", str(taken))
        self.driver.click("tunnel-editor-save")
        tunnel = self.wait(
            lambda: next(
                (t for t in self.driver.get_state("tunnels") or [] if t.get("name") == name),
                None,
            ),
            what="the tunnel",
        )
        tid = tunnel["id"]
        self.stops.append(f"tunnel-stop-{tid}")
        assert on_agent(tunnel, agent["id"]), tunnel

        self.open_services_sidebar()
        self.driver.click(f"tunnel-start-{tid}")
        state = self.wait(
            lambda: (s := self._tunnel_state(tid)).get("status") == "error" and s,
            timeout=60.0,
            what="the start on a taken port to fail",
        )
        free_port = self._offered("tunnel", tid, state, taken, agent["name"])

        self.driver.click(f"tunnel-reason-step-{USE_PORT}-{tid}")
        self.wait(
            lambda: self._tunnel_state(tid).get("status") == "connected",
            timeout=60.0,
            what=f"the tunnel to run on port {free_port}",
        )
        saved = self._tunnel(tid) or {}
        local_port = ((saved.get("tunnelType") or {}).get("config") or {}).get("localPort")
        assert local_port == free_port, saved
        assert on_agent(saved, agent["id"]), f"the tunnel left its agent: {saved}"
        self.wait(lambda: self._listens(free_port), what=f"the agent to listen on {free_port}")
