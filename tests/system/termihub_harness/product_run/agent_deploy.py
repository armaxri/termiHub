"""Deploying this machine's locally built agent to the run's native sshd.

Shared by the product-run phases that need a live remote agent: the Remote
agent phase grades each deploy step on its own; other phases (e.g. "Rows show
names", #5769) only need a connected agent and use
:meth:`AgentDeployUi.deploy_and_connect_agent`.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Any

import psutil
import pytest

from termihub_harness import SSH_HOST
from termihub_harness.orchestrator import REPO_ROOT

#: Deploy uploads a debug agent (~100 MB) over SFTP and runs the install script.
DEPLOY_TIMEOUT = 300.0


def agent_file_name(platform: str = sys.platform) -> str:
    """The agent build's file name: ``termihub-agent.exe`` on Windows (#7651)."""
    return "termihub-agent.exe" if platform == "win32" else "termihub-agent"


def agent_binary(root: Path = REPO_ROOT, platform: str = sys.platform) -> Path | None:
    """The locally built agent for this machine, newest of debug/release."""
    name = agent_file_name(platform)
    found = [root / "target" / kind / name for kind in ("debug", "release")]
    found = [p for p in found if p.is_file()]
    return max(found, key=lambda p: p.stat().st_mtime) if found else None


def _executable_of(info: dict[str, Any]) -> str:
    """The process's executable path, or ``""`` when it cannot be read.

    ``exe`` is the kernel's view; Linux appends `` (deleted)`` once the binary was
    replaced on disk (a redeploy). When ``exe`` is unreadable, an absolute
    ``argv[0]`` stands in for it.
    """
    exe = (info.get("exe") or "").removesuffix(" (deleted)")
    if not exe:
        cmdline = info.get("cmdline") or []
        if cmdline and os.path.isabs(cmdline[0]):
            exe = cmdline[0]
    return exe


def reap_agents_under(root: Path) -> list[int]:
    """Stop processes whose executable lives under ``root`` (this run's deploy only)."""
    stopped = []
    root_s = os.path.realpath(root)
    for proc in psutil.process_iter(["pid", "exe", "cmdline"]):
        exe = _executable_of(proc.info)
        if exe and os.path.realpath(exe).startswith(root_s + os.sep):
            try:
                proc.terminate()
                stopped.append(proc.pid)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
    psutil.wait_procs([psutil.Process(p) for p in stopped if psutil.pid_exists(p)], timeout=5)
    return stopped


def agent_state_dir(session_home: Path) -> Path:
    """Where an agent on the run's sshd keeps ``state.json`` and its saved connections.

    The native sshd fixture ``SetEnv``s ``XDG_CONFIG_HOME=<session home>/.config``
    for every session (``--scratch-home``), and the agent honours it first.
    """
    return session_home / ".config" / "termihub-agent"


def reset_host_agent(session_home: Path) -> list[int]:
    """Stop every agent this run started on its sshd and forget their sessions (#7035).

    Every agent phase logs in as the same user with the same session home, so the
    agents they deploy share one ``state.json`` (sessions, saved connections) and
    one registry: a phase saw the sessions earlier phases left behind. Stopping
    each process whose executable lives under the session home (the agents,
    their session daemons and the registry, never anything outside this run's
    scratch home) and removing the agent state dir gives the next phase an empty
    host. Returns the stopped processes.
    """
    stopped = reap_agents_under(session_home)
    shutil.rmtree(agent_state_dir(session_home), ignore_errors=True)
    return stopped


class AgentDeployUi:
    """Create, deploy and connect a remote agent on the run's native sshd.

    Mixed into a product-run phase together with ``SshPhaseUi`` (for
    :meth:`need_native`), ``AgentUi`` and ``ConnectionsUi`` (for
    ``KEY_PATH_INPUT``).
    """

    def _connected_or_error(self, name: str) -> dict[str, Any] | str | None:
        """The agent once connected, ``"error"`` once the connect failed, else ``None``."""
        if self.driver.exists(self.HOSTKEY_PROMPT):
            self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
            return None
        agent = self.find_agent(name)
        # A failed connect shows its reason row, no dialog (#6184).
        if agent and self.driver.exists(self.reason_testid(agent["id"])):
            return "error"
        return agent if agent and agent.get("connectionState") == "connected" else None

    def _park_connected_agents(self) -> list[str]:
        """Disconnect every agent the app still holds, so none reconnects into the reset.

        The app reconnects a lost agent at once (#6246) and re-runs its binary,
        which would bring an earlier phase's agent back into the host this phase
        just reset. Best effort: an agent that does not settle is reported in the
        evidence. Returns the names it disconnected.
        """
        parked = []
        for agent in self.remote_agents():
            if agent.get("connectionState") not in ("connected", "reconnecting"):
                continue
            try:
                self.disconnect_agent(agent["name"])
                parked.append(agent["name"])
            except Exception:  # noqa: BLE001 - best effort; the reset still stops the process
                pass
        if parked:
            try:
                self.wait(
                    lambda: all(self.agent_connection_state(n) == "disconnected" for n in parked),
                    timeout=30.0, what="the earlier phases' agents to disconnect",
                )
            except AssertionError:
                if hasattr(self, "evidence"):
                    self.evidence(f"agents still not disconnected: {parked}")
        return parked

    def deploy_and_connect_agent(self, name: str, *, install_dir: str) -> dict[str, Any]:
        """Define agent ``name`` (key auth), install the local build, connect it.

        The phase gets an agent of its own (#7035): every agent an earlier phase
        left on the host is disconnected and stopped and the agent state is
        removed (:func:`reset_host_agent`), and the new agent's path is set to
        ``<session home>/<install_dir>/termihub-agent`` before its first connect,
        so it cannot reach an agent another phase installed. The connect then
        reads "not installed" and the setup installs the local build there.
        Skips the step when there is no native sshd or no built agent. Returns
        the connected agent.
        """
        native = self.need_native()
        binary = agent_binary()
        if binary is None:
            raise pytest.skip.Exception("no built agent (cargo build -p termihub-agent)")
        target = native.session_home / install_dir / "termihub-agent"
        self.open_agents_sidebar()
        parked = self._park_connected_agents()
        stopped = reset_host_agent(native.session_home)
        if hasattr(self, "evidence") and (parked or stopped):
            self.evidence(f"reset the host agent: disconnected {parked}, stopped pids {stopped}")
        self.driver.click(self.NEW_AGENT)
        self.wait(lambda: self.driver.exists(self.EDITOR_NAME), what="the agent editor")
        self.driver.type(self.EDITOR_NAME, name)
        self.driver.type("field-host", SSH_HOST)
        self.driver.type("field-port", str(native.target.port))
        self.driver.type("field-username", native.target.username)
        self.driver.select("field-authMethod", "key")
        self.wait(lambda: self.driver.exists(self.KEY_PATH_INPUT), what="the key path field")
        self.driver.type(self.KEY_PATH_INPUT, str(native.client_key))
        self.driver.click(self.EDITOR_SAVE)
        agent = self.require_agent(name)
        # Without a path the connect runs the default ~/.local/bin agent, which
        # the Remote agent phase installed: this phase's own path instead.
        self.set_agent_path(agent["id"], str(target))

        self.connect_agent(name)
        # Only this phase's own install (a retried step) can answer at once now.
        outcome = self.wait(
            lambda: self._connected_or_error(name), timeout=60.0,
            what="the agent to connect or report that none is installed",
        )
        if isinstance(outcome, dict):
            if hasattr(self, "evidence"):
                self.evidence(f"agent {name!r} connected to its own install at {target}")
            return outcome
        self.click_failure_step(name, "setup")
        self.wait_setup_ready()
        self.driver.type(self.SETUP_REMOTE_PATH, str(target))
        self.start_local_agent_setup(str(binary))
        self.wait(
            lambda: not self.driver.exists(self.SETUP_CANCEL_RUNNING)
            or self.driver.exists("agent-setup-error"),
            timeout=DEPLOY_TIMEOUT,
            interval=2.0,
            what="the deploy to finish",
        )
        if self.driver.exists("agent-setup-error"):
            raise AssertionError(f"setup error: {self.driver.get_text('agent-setup-error')}")
        self.wait(lambda: target.is_file(), timeout=30.0, what=f"{target} on the host")
        # The app stores the chosen path as the agent's path once the setup's
        # shell has ended (#5999); it is the path set above, so this holds.
        self.wait(
            lambda: ((self.find_agent(name) or {}).get("config") or {}).get("agentPath")
            == str(target),
            timeout=60.0,
            what="the app to store the agent's install path",
        )

        self.connect_agent(name)
        return self.wait_agent_connected(name, timeout=90.0)
