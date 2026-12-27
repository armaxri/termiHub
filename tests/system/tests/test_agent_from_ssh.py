"""A new remote agent from a host already reached over SSH (#9470, #9490).

Drives the two ways the New remote agent editor is filled from SSH settings the
user already has, in the real app through the bridge:

* **Use as remote agent…** (``context-connection-use-as-agent``) on a saved SSH
  connection's row menu. The connection signs in with a key and goes through an
  inline jump host. The editor opens filled with its host, port, user, sign-in
  method and key path, says where the settings came from
  (``connection-editor-agent-source``) and warns that the agent connects to its
  host directly, without the jump host (``connection-editor-agent-source-route``).
  The saved agent holds the copy and no password.
* **Fill from ~/.ssh/config…** (``ssh-config-import-connection-open``) in a blank
  New remote agent editor. The app's ``HOME`` is a scratch directory holding a
  fixture ``~/.ssh/config``, never the user's own. A direct host fills the form
  with no route warning. A ``ProxyJump`` host then replaces it and adds the
  warning. The saved agent holds that host's target and no password.

Nothing connects: no container and no sshd are needed. The editor's prefill and
import logic is also covered by vitest (``ConnectionEditor.agentFromSsh.test.tsx``,
``remoteAgentFromSsh.test.ts``).

Skipped on Windows: the app finds ``~/.ssh/config`` through the OS profile
folder there, which a ``HOME`` override does not move, so the fixture could
not stand in for the user's config.

The ``test_grade_*`` functions grade the fixture writer and the agent checks
without an app and run in the normal lane.
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Mapping, Optional

import pytest

from termihub_harness import (
    SSH_KEY_PATH,
    AgentUi,
    ConnectionsUi,
    JumpHostUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.product_run.ui import make_profile_home
from termihub_harness.saved_connections import load_store

#: The row-menu entry that opens New remote agent from a saved SSH connection.
CTX_USE_AS_AGENT = "context-connection-use-as-agent"
#: The editor's line naming where the agent's settings came from.
AGENT_SOURCE = "connection-editor-agent-source"
#: The warning under it when the source went through a jump host or proxy.
AGENT_SOURCE_ROUTE = "connection-editor-agent-source-route"
#: The "Fill from ~/.ssh/config…" link beside Host.
IMPORT_OPEN = "ssh-config-import-connection-open"
IMPORT_DIALOG = "ssh-connection-import-dialog"
IMPORT_LIST = "ssh-connection-import-list"

#: The saved SSH connection the first test starts the agent from (invented hosts).
SOURCE_HOST = "build.example.test"
SOURCE_PORT = 2209
SOURCE_USER = "builder"
BASTION_HOST = "bastion.example.test"
BASTION_PORT = 2201

#: The fixture config's hosts: alias -> (host, port, user). The key path is
#: written under the scratch home, see :func:`ssh_config_text`.
DIRECT_ALIAS = "agent-direct"
DIRECT = ("direct.example.test", 2202, "deploy")
JUMP_ALIAS = "agent-via-jump"  # unbound: a host alias in the fixture config
JUMP = ("inner.example.test", 2222, "ops")
KEY_NAME = "id_agent_fixture"


def ssh_config_text(key_path: Path) -> str:
    """The fixture ``~/.ssh/config``: a direct key host and a host behind a jump."""
    return (
        "# termiHub system test fixture (#9490): invented hosts, nothing here is real.\n"
        "Host agent-bastion\n"
        "    HostName bastion.example.test\n"
        "    User jump\n"
        "\n"
        f"Host {DIRECT_ALIAS}\n"
        f"    HostName {DIRECT[0]}\n"
        f"    Port {DIRECT[1]}\n"
        f"    User {DIRECT[2]}\n"
        f"    IdentityFile {key_path}\n"
        "\n"
        f"Host {JUMP_ALIAS}\n"
        f"    HostName {JUMP[0]}\n"
        f"    Port {JUMP[1]}\n"
        f"    User {JUMP[2]}\n"
        "    ProxyJump agent-bastion\n"
    )


def write_ssh_config(home: Path, *, real_home: Optional[Path] = None) -> Path:
    """Write the fixture config to ``home/.ssh/config``; never into the real home.

    Returns the key path the config names (an empty placeholder file, so the
    editor's key check finds a file).
    """
    real = Path(real_home if real_home is not None else os.path.expanduser("~"))
    if os.path.realpath(home) == os.path.realpath(real):
        raise ValueError(f"refusing to write an ssh config into the real home {real}")
    ssh_dir = Path(home) / ".ssh"
    ssh_dir.mkdir(parents=True, exist_ok=True)
    ssh_dir.chmod(0o700)
    key_path = ssh_dir / KEY_NAME
    key_path.write_text("", encoding="utf-8")
    key_path.chmod(0o600)
    config = ssh_dir / "config"
    config.write_text(ssh_config_text(key_path), encoding="utf-8")
    config.chmod(0o600)
    return key_path


def agent_problems(
    agent: Optional[Mapping[str, Any]], want: Mapping[str, Any]
) -> list[str]:
    """What a saved agent's ``config`` gets wrong against ``want``, and any password."""
    if agent is None:
        return ["the agent is not saved"]
    config = agent.get("config")
    config = config if isinstance(config, dict) else {}
    problems = [
        f"{key} is {config.get(key)!r}, not {value!r}"
        for key, value in want.items()
        if config.get(key) != value
    ]
    if config.get("password"):
        problems.append("it holds a password")
    return problems


def stored_agent(config_dir: Path, name: str) -> Optional[dict[str, Any]]:
    """The agent ``name`` as ``connections.json`` stores it, or ``None``."""
    doc = load_store(config_dir)
    agents = doc.get("agents") if isinstance(doc, dict) else None
    for agent in agents if isinstance(agents, list) else ():
        if isinstance(agent, dict) and agent.get("name") == name:
            return agent
    return None


# ── grades without an app ───────────────────────────────────────────────────
def test_grade_the_ssh_config_never_goes_into_the_real_home(tmp_path):
    with pytest.raises(ValueError):
        write_ssh_config(tmp_path, real_home=tmp_path)
    home = tmp_path / "scratch"
    key = write_ssh_config(home, real_home=tmp_path)
    text = (home / ".ssh" / "config").read_text(encoding="utf-8")
    assert key == home / ".ssh" / KEY_NAME and key.is_file()
    assert f"IdentityFile {key}\n" in text
    for alias in (DIRECT_ALIAS, JUMP_ALIAS):
        assert f"Host {alias}\n" in text


def test_grade_agent_problems():
    want = {"host": "h", "port": 22}
    assert agent_problems(None, want) == ["the agent is not saved"]
    assert agent_problems({"config": {"host": "h", "port": 22}}, want) == []
    assert (
        agent_problems({"config": {"host": "h", "port": 22, "password": ""}}, want)
        == []
    )
    assert agent_problems(
        {"config": {"host": "x", "port": 22, "password": "pw"}}, want
    ) == [
        "host is 'x', not 'h'",
        "it holds a password",
    ]


# ── live ────────────────────────────────────────────────────────────────────
@pytest.mark.integration
@pytest.mark.skipif(
    sys.platform.startswith("win"),
    reason="HOME does not move the Windows profile folder",
)
class TestAgentFromSsh(
    AgentUi, JumpHostUi, ConnectionsUi, SettingsUi, SidebarUi, TabsUi, SystemTest
):
    """One app with a scratch HOME; each test saves its own agent."""

    scratch_home: Path
    key_path: Path

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        env = super().extra_app_env(request)
        root = Path(tempfile.mkdtemp(prefix="termihub-agent-from-ssh-"))
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        home = make_profile_home(root / "home")
        cls.scratch_home = home
        cls.key_path = write_ssh_config(home)
        return {**env, "HOME": str(home)}

    @pytest.fixture(autouse=True)
    def _clean_slate(self):
        yield
        self.dismiss_menu()
        self.close_all_tabs()
        self.switch_to_connections_sidebar()

    def _field(self, test_id: str) -> str:
        self.wait(lambda: self.driver.exists(test_id), what=f"the {test_id} field")
        return self.driver.get_value(test_id)

    def _field_text(self, test_id: str) -> str:
        return self.wait(
            lambda: self.driver.exists(test_id) and self.driver.get_text(test_id),
            what=f"the {test_id} text",
        )

    def _source_text(self) -> str:
        return self._field_text(AGENT_SOURCE)

    def _assert_form(self, host: str, port: int, user: str, auth: str) -> None:
        self.wait(
            lambda: self._field("field-host") == host, what=f"Host to read {host!r}"
        )
        assert self._field("field-port") == str(port)
        assert self._field("field-username") == user
        assert self._field("field-authMethod") == auth

    def _import_host(self, alias: str) -> None:
        self.wait(
            lambda: self.driver.exists(IMPORT_OPEN), what="Fill from ~/.ssh/config…"
        )
        self.driver.click(IMPORT_OPEN)
        self.wait(
            lambda: self.driver.exists(IMPORT_LIST), what="the ~/.ssh/config hosts"
        )
        row = f"ssh-connection-import-host-{alias}"
        self.wait(lambda: self.driver.exists(row), what=f"the {alias!r} host row")
        self.driver.click(row)
        self.wait(
            lambda: not self.driver.exists(IMPORT_DIALOG), what="the import to close"
        )

    def _save_agent(self, name: str) -> dict[str, Any]:
        self.driver.click(self.EDITOR_SAVE)
        return self.require_agent(name)

    # ── Use as remote agent… on a saved SSH connection ───────────────────────
    def test_use_ssh_connection_as_remote_agent(self):
        self.open_agents_sidebar()  # experimental features on: the entry needs them
        source = unique_name("agent-source")
        self.create_ssh_connection(
            source,
            host=SOURCE_HOST,
            port=SOURCE_PORT,
            username=SOURCE_USER,
            auth_method="key",
            key_path=str(SSH_KEY_PATH),
            before_save=lambda: self.fill_jump_host(
                host=BASTION_HOST,
                port=BASTION_PORT,
                username="jump",
                key_path=SSH_KEY_PATH,
            ),
        )
        self.require_stable_connection(source)

        self.connection_context_action(source, CTX_USE_AS_AGENT)
        self.wait(
            lambda: self.driver.exists(self.EDITOR_NAME),
            what="the New remote agent editor",
        )
        self._assert_form(SOURCE_HOST, SOURCE_PORT, SOURCE_USER, "key")
        assert self._field(self.KEY_PATH_INPUT) == str(SSH_KEY_PATH)
        said = self._source_text()
        assert "From SSH connection" in said and source in said, said
        warning = self._field_text(AGENT_SOURCE_ROUTE)
        assert "jump host" in warning and "directly" in warning, warning

        name = unique_name("agent-from-ssh")
        self.driver.type(self.EDITOR_NAME, name)
        agent = self._save_agent(name)
        want = {
            "host": SOURCE_HOST,
            "port": SOURCE_PORT,
            "username": SOURCE_USER,
            "authMethod": "key",
            "keyPath": str(SSH_KEY_PATH),
        }
        assert not agent_problems(agent, want), agent_problems(agent, want)
        stored = self.wait(
            lambda: stored_agent(self.config_dir, name),
            what="the agent in connections.json",
        )
        assert not agent_problems(stored, want), agent_problems(stored, want)
        # A copy, not a link: the agent carries no route of its own.
        assert not (stored.get("config") or {}).get("jumpHosts"), stored

    # ── Fill from ~/.ssh/config… in a blank New remote agent editor ──────────
    def test_fill_new_remote_agent_from_ssh_config(self):
        self.open_agents_sidebar()
        self.driver.click(self.NEW_AGENT)
        self.wait(
            lambda: self.driver.exists(self.EDITOR_NAME),
            what="the New remote agent editor",
        )
        assert not self.driver.exists(AGENT_SOURCE), "a blank agent names no source"

        self._import_host(DIRECT_ALIAS)
        self._assert_form(*DIRECT, "key")
        assert self._field(self.KEY_PATH_INPUT) == str(self.key_path)
        assert self._field(self.EDITOR_NAME) == DIRECT_ALIAS
        said = self._source_text()
        assert "~/.ssh/config" in said and DIRECT_ALIAS in said, said
        assert not self.driver.exists(AGENT_SOURCE_ROUTE), (
            "a direct host has no route warning"
        )

        # A host behind a jump replaces it and says the agent connects directly.
        self._import_host(JUMP_ALIAS)
        self._assert_form(*JUMP, "agent")
        self.wait(
            lambda: JUMP_ALIAS in (self.driver.get_text(AGENT_SOURCE) or ""),
            what="the source line to name the jump host's alias",
        )
        warning = self._field_text(AGENT_SOURCE_ROUTE)
        assert "jump host" in warning and "directly" in warning, warning

        name = unique_name("agent-from-config")
        self.driver.type(self.EDITOR_NAME, name)
        agent = self._save_agent(name)
        want = {
            "host": JUMP[0],
            "port": JUMP[1],
            "username": JUMP[2],
            "authMethod": "agent",
        }
        assert not agent_problems(agent, want), agent_problems(agent, want)
        # The direct host's key was replaced, never mixed in.
        assert not (agent.get("config") or {}).get("keyPath"), agent
