"""Remote-agent flows (issue #974, port of ``infrastructure/remote-agent.test.js``).

``AgentUi`` drives the **Remote Agents** subsystem: creating a remote-agent
definition via the experimental Remote Agents sidebar group, the agent
context-menu (connect / setup), the reason row a failed connect shows under the
agent's header (#6160, #6184: no dialog opens by itself; the row's Show error opens
the connection-error dialog), and the agent-setup wizard.

Remote agents are a distinct entity from regular connections — they live in the
``remoteAgents`` store (not ``connections``), are created through the dedicated
**New Remote Agent** (`+`) button (the connection editor no longer offers a
"remote" type), and render as ``agent-node-<id>`` rows whose context menu is
triggered from the ``agent-header-<id>`` child. The group is gated behind
experimental features, so suites also mix in
:class:`~termihub_harness.ui.SettingsUi` and
:class:`~termihub_harness.ui.SidebarUi`; the connect/setup flows raise the shared
password prompt, so :class:`~termihub_harness.ui.PasswordPromptUi` too.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

from .base import HarnessMixin

#: Projection region id for the agents domain (region-authoritative since #2409;
#: twin of the frontend ``AGENTS_REGION`` const). Its cache is the raw store
#: snapshot keyed ``agents`` / ``sessions`` / ``definitions`` / ``folders`` —
#: **not** the ``appStore``-named ``remoteAgents`` / ``agentSessions`` / … slices,
#: which no longer exist on the store.
AGENTS_REGION = "agents"

#: How long an agent setup through the app may take: the upload of the test
#: agent over the loopback sshd and the script on a busy Windows runner.
SETUP_DEADLINE = 300.0


def _same_windows_path(a: str, b: str) -> bool:
    return a.replace("\\", "/").lower() == b.replace("\\", "/").lower()


def setup_tab_end(variant: Optional[str]) -> Optional[str]:
    """The setup tab's end strip ``variant``, or ``None`` while it has no outcome.

    A Windows setup's strip reads ``agent-setup-checking`` from the end of its
    shell until the check on the host decides (#5992): that is not an end.
    """
    if variant is None or variant == "agent-setup-checking":
        return None
    return variant


def windows_setup_problems(
    variant: Optional[str], saved_path: Optional[str], expected_path: Optional[str]
) -> list[str]:
    """What is wrong with an agent the app set up on Windows (#5533).

    ``variant`` is the setup tab's end strip (``agent-setup-installed`` when it
    installed), ``saved_path`` the ``agentPath`` the app stored afterwards and
    ``expected_path`` the managed install path the fixture knows. A ``None``
    ``expected_path`` (a POSIX host, which keeps the default path) checks only
    that the setup installed.
    """
    problems = []
    if variant != "agent-setup-installed":
        problems.append(f"the setup ended {variant!r}, not installed")
    if expected_path is None:
        return problems
    if saved_path is None or not _same_windows_path(saved_path, expected_path):
        problems.append(
            f"the app stored agentPath {saved_path!r}, not the managed install path "
            f"{expected_path!r}"
        )
    return problems


class AgentUi(HarnessMixin):
    """Create remote agents and drive their menu, error dialog, and setup wizard."""

    if TYPE_CHECKING:  # borrowed: enable_experimental_features from SettingsUi,
        # switch_to_connections_sidebar from SidebarUi (suites mix both in)
        def enable_experimental_features(self) -> None: ...
        def switch_to_connections_sidebar(self) -> None: ...

        @property
        def config_dir(self) -> Path: ...  # from SystemTest

    NEW_AGENT = "connection-list-new-agent"
    EDITOR_NAME = "connection-editor-name-input"
    EDITOR_SAVE = "connection-editor-save"

    CTX_CONNECT = "context-agent-connect"
    CTX_SETUP = "context-agent-setup"
    CTX_DISCONNECT = "context-agent-disconnect"
    CTX_REFRESH = "context-agent-refresh"
    CTX_NEW_SHELL = "context-agent-new-shell"
    CTX_NEW_CONNECTION = "context-agent-new-connection"
    CTX_AGENT_EDIT = "context-agent-edit"
    CTX_AGENT_DELETE = "context-agent-delete"
    #: "Replace with verified agent…" on an Unverified agent, connected or not (#7880).
    CTX_REPLACE_UNVERIFIED = "context-agent-replace-unverified"

    # Agent-definition editor (opened as a tab via "New Connection"): a saved
    # shell/serial connection under a connected agent, optionally persistent.
    DEF_EDITOR_NAME = "connection-editor-name-input"
    DEF_EDITOR_TYPE = "connection-editor-type-select"
    DEF_EDITOR_PERSISTENT = "connection-editor-persistent"
    DEF_EDITOR_SAVE = "connection-editor-save"

    # Per-definition persistent-session action buttons (id suffix is the def id).
    CTX_DEF_START_PERSISTENT = "context-agent-def-start-persistent"
    # A saved definition's row menu "Delete" and its confirmation (#7524).
    CTX_DEF_DELETE = "context-agent-def-delete"
    CONFIRM_DEF_DELETE = "confirm-delete-confirm"

    # A failed connect's reason row under the agent header (#6160) and its
    # next steps: setup, update, edit, force-reconnect, details (#6184).
    REASON = "agent-reason-{agent_id}"
    REASON_STEP = "agent-reason-step-{step}-{agent_id}"

    # The connection-error dialog the row's Details opens.
    ERROR_TITLE = "connection-error-title"
    ERROR_MESSAGE = "connection-error-message"
    ERROR_SETUP_AGENT = "connection-error-setup-agent"
    ERROR_DETAILS = "connection-error-details"
    ERROR_CLOSE = "connection-error-close"

    SETUP_CANCEL = "agent-setup-cancel"
    SETUP_REMOTE_PATH = "agent-setup-remote-path"
    SETUP_ARCH = "agent-setup-arch-select"
    #: The folded Details holding the build and the install path (#9936).
    SETUP_DETAILS = "agent-setup-details"
    SETUP_DETAILS_SUMMARY = "agent-setup-details-summary"
    SETUP_SUBMIT = "agent-setup-submit"
    SETUP_SOURCE_LOCAL = "agent-setup-source-local"
    #: The verified GitHub-release download source (a Radix radio: ``data-state``).
    SETUP_SOURCE_GITHUB = "agent-setup-source-github"
    #: The description the dialog shows when it replaces an Unverified agent (#7880).
    SETUP_REPLACE_DESCRIPTION = "agent-setup-replace-description"
    SETUP_BINARY_PATH = "agent-setup-binary-path"
    #: The "install this unverified binary" confirmation a local file needs (#7672).
    SETUP_ALLOW_UNVERIFIED = "agent-setup-allow-unverified"
    SETUP_PROGRESS = "agent-setup-progress"
    SETUP_CANCEL_RUNNING = "agent-setup-cancel-running"

    # Deferred-update banner (#1352), rendered under a *connected* agent's row.
    # The id suffix is the agent id. Apply Now's *deferred/busy* outcome is driven
    # live against the armed agent container in
    # tests/system/tests/test_agent_update_apply_now_live.py (#1520 / #1546); its
    # applied-immediately outcome stays unassertable live (the idle apply re-execs
    # before the RPC responds) and remains a Vitest case.
    UPDATE_BANNER = "agent-update-banner"
    UPDATE_BANNER_DISMISS = "agent-update-banner-dismiss"
    UPDATE_BANNER_APPLY = "agent-update-banner-apply"
    UPDATE_BANNER_TITLE = "agent-update-banner-title"
    UPDATE_BANNER_NOTE = "agent-update-banner-note"
    # The collapsed list of open session names under the buttons (#7039); item
    # ``i`` is ``agent-update-banner-session-<agentId>-<i>``.
    UPDATE_BANNER_SESSIONS = "agent-update-banner-sessions"
    UPDATE_BANNER_SESSION = "agent-update-banner-session"
    # The confirm that "Update when sessions close" shows while the agent has
    # open session tabs (#7039).
    UPDATE_CONFIRM = "agent-update-confirm"

    # ── lookups ─────────────────────────────────────────────────────────────────
    def remote_agents(self) -> list[dict[str, Any]]:
        # Region-authoritative (#2409): read the `agents` projection region, whose
        # raw cache lists the agents under the `agents` key (the old
        # get_state("remoteAgents") path no longer resolves — #2479).
        value = self.projection_region_cache(AGENTS_REGION).get("agents")
        return [a for a in value if isinstance(a, dict)] if isinstance(value, list) else []

    def find_agent(self, name: str) -> Optional[dict[str, Any]]:
        return next((a for a in self.remote_agents() if a.get("name") == name), None)

    def require_agent(self, name: str) -> dict[str, Any]:
        return self.wait(lambda: self.find_agent(name), what=f"remote agent {name!r}")

    def agent_header_testid(self, agent_id: str) -> str:
        """The context-menu trigger element for an agent row (the header, not the node)."""
        return f"agent-header-{agent_id}"

    def agent_row_says_unverified(self, agent_id: str) -> bool:
        """Whether the agent's row says its install is unverified (#7776).

        The header is the shared one-line row (#8251): its tooltip, which is
        also the row's accessible description, says it, and so does its one
        warning mark while the agent is connected.
        """
        row = f"agent-row-{agent_id}"
        if not self.driver.exists(row):
            return False
        said = self.driver.get_attribute(row, "aria-description") or ""
        return "Unverified" in said

    def agent_unverified(self, name: str) -> bool:
        """Whether the backend marked the agent's install unverified (#7776)."""
        agent = self.find_agent(name)
        return bool(agent and agent.get("unverifiedInstall"))

    # ── create ──────────────────────────────────────────────────────────────────
    def open_agents_sidebar(self) -> None:
        """Reveal the experimental Remote Agents group in the connections sidebar."""
        self.enable_experimental_features()
        self.switch_to_connections_sidebar()
        self.wait(lambda: self.driver.exists(self.NEW_AGENT), what="the New Remote Agent button")

    def create_remote_agent(
        self,
        name: str,
        *,
        host: str,
        port: int,
        username: str,
        auth_method: str = "password",
        agent_path: Optional[str] = None,
        description: Optional[str] = None,
        key_path: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create a remote-agent definition via the New Remote Agent editor.

        The agent editor has no connection-type select (the type is fixed); it
        renders the same ``field-host`` / ``field-port`` / ``field-username`` /
        ``field-authMethod`` fields as SSH. Returns the saved agent. A non-None
        ``agent_path`` is then stored as its ``agentPath`` (:meth:`set_agent_path`).
        ``description`` fills the optional one-line description (#5770).
        ``key_path`` fills the key file of a ``"key"`` agent; without it the
        connect fails on the key ("The SSH key file can't be read", #7035)
        before it reaches the agent.
        """
        self.open_agents_sidebar()
        self.driver.click(self.NEW_AGENT)
        self.wait(lambda: self.driver.exists(self.EDITOR_NAME), what="the agent editor")
        self.driver.type(self.EDITOR_NAME, name)
        if description is not None:
            self.driver.type("connection-editor-description-input", description)
        self.driver.type("field-host", str(host))
        self.driver.type("field-port", str(port))
        self.driver.type("field-username", username)
        # The select's trigger mirrors its value as `data-value`; skip opening
        # its listbox when the default already is the method (#5609: a loaded
        # Windows runner once missed the portalled option).
        current = self.driver.get_attribute("field-authMethod", "data-value")
        if auth_method and current != auth_method:
            self.driver.select("field-authMethod", auth_method)
        if key_path is not None:
            key_input = "field-keyPath-key-path-input"  # ConnectionsUi.KEY_PATH_INPUT
            self.wait(lambda: self.driver.exists(key_input), what="the key path field")
            self.driver.type(key_input, key_path)
        self.driver.click(self.EDITOR_SAVE)
        agent = self.require_agent(name)
        if agent_path is not None:
            agent = self.set_agent_path(agent["id"], agent_path)
        return agent

    def create_deployed_agent(
        self, name: str, *, host: str, port: int, username: str, password: str
    ) -> dict[str, Any]:
        """Create a password-auth agent on the deployed-agent host, ready to connect.

        In the ``remote-agent`` container and on the macOS native sshd the agent
        already sits at the app's default path. On the Windows native sshd the
        agent is installed through the app's own Setup, which stores its
        managed install path (#5533): no suite writes ``agentPath`` itself.
        """
        from termihub_harness.fixtures import deployed_agent_binary, deployed_agent_path

        agent = self.create_remote_agent(name, host=host, port=port, username=username)
        expected = deployed_agent_path()
        if expected is None:
            return agent
        return self.deploy_agent_through_setup(
            name, binary=str(deployed_agent_binary()), password=password, expected_path=expected
        )

    def deploy_agent_through_setup(
        self, name: str, *, binary: str, password: str, expected_path: Optional[str]
    ) -> dict[str, Any]:
        """Install the agent ``name`` runs the way a user does, through its Setup.

        Opens the agent's Setup, answers the password prompts its SSH sessions
        raise, picks the local ``binary`` and waits until the setup tab ends;
        then the app must have stored ``expected_path`` (the managed install
        path) as the agent's ``agentPath`` (#5533). A ``None`` ``expected_path``
        (a POSIX host: the default path stays) checks only that it installed.
        Closes the setup tab.
        """
        self.open_agent_setup(name)
        try:
            return self._run_agent_setup_deploy(
                name, binary=binary, password=password, expected_path=expected_path
            )
        except BaseException:
            # A failed setup must not leave its dialog over the next test's
            # buttons: every later click would fail as covered (#7672 cascade).
            try:
                self.close_agent_setup_if_present()
            except Exception:  # noqa: BLE001 - best effort; the original error wins
                pass
            raise

    def _run_agent_setup_deploy(
        self, name: str, *, binary: str, password: str, expected_path: Optional[str]
    ) -> dict[str, Any]:
        """The body of :meth:`deploy_agent_through_setup` after its Setup opened."""
        self.wait_setup_form(password)
        self.start_local_agent_setup(binary)

        def ended() -> Optional[str]:
            if getattr(self, "password_prompt_open")():
                getattr(self, "handle_password_prompt")(password)
                return None
            if self.driver.exists(self.HOSTKEY_PROMPT):
                self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
                return None
            if not self.driver.exists("agent-setup-tab-strip"):
                return None
            return setup_tab_end(
                self.driver.get_attribute("terminal-disconnect-overlay", "data-variant")
            )

        variant = self.wait(
            ended, timeout=SETUP_DEADLINE, interval=2.0, what="the agent setup tab to end"
        )
        reason = (
            self.driver.get_text("agent-setup-tab-reason")
            if self.driver.exists("agent-setup-tab-reason")
            else ""
        )
        agent = self.require_agent(name)

        def stored() -> Optional[dict[str, Any]]:
            found = self.find_agent(name) or {}
            path = (found.get("config") or {}).get("agentPath")
            matches = path and expected_path and _same_windows_path(path, expected_path)
            return found if matches else None

        if variant == "agent-setup-installed" and expected_path is not None:
            try:
                agent = self.wait(stored, timeout=30.0, what="the app to store the install path")
            except AssertionError:
                agent = self.require_agent(name)
        saved = (agent.get("config") or {}).get("agentPath")
        problems = windows_setup_problems(variant, saved, expected_path)
        assert not problems, f"{problems}: {reason}"
        self.driver.click("agent-setup-tab-close-btn")
        self.wait(
            lambda: not self.driver.exists("agent-setup-tab-strip"),
            what="the setup tab to close",
        )
        return agent

    #: The connection store in the app's config dir that holds the agents.
    CONNECTIONS_FILE = "connections.json"

    def set_agent_path(self, agent_id: str, path: str, *, timeout: float = 30.0) -> dict[str, Any]:
        """Store ``path`` as the saved agent's ``agentPath``; return the agent.

        The editor has no field for it: the app sets it from the install path
        its deploy reports (a Windows host's ``%LOCALAPPDATA%`` install, #5511).
        The harness edits the saved agent in ``connections.json`` instead, as a
        parallel instance would: the app watches the file and reloads it within
        a second, so the agents region, and every connect, carry the path. Waits
        for the agent to be saved first, and for the region to show the path.
        """
        store = self.config_dir / self.CONNECTIONS_FILE

        def saved() -> Optional[dict[str, Any]]:
            try:
                doc = json.loads(store.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None
            agents = doc.get("agents") if isinstance(doc, dict) else None
            entry = next(
                (a for a in agents or () if isinstance(a, dict) and a.get("id") == agent_id),
                None,
            )
            return doc if entry is not None else None

        doc = self.wait(saved, timeout=timeout, what=f"agent {agent_id!r} to be saved")
        for entry in doc["agents"]:
            if entry.get("id") == agent_id:
                entry.setdefault("config", {})["agentPath"] = path
        tmp = store.with_name(f"{store.name}.harness-{os.getpid()}.tmp")
        tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
        _replace_with_retry(tmp, store)

        def carried() -> Optional[dict[str, Any]]:
            agent = next((a for a in self.remote_agents() if a.get("id") == agent_id), None)
            config = agent.get("config") if agent else None
            return agent if isinstance(config, dict) and config.get("agentPath") == path else None

        return self.wait(carried, timeout=timeout, what=f"agent {agent_id!r} to carry {path!r}")

    # ── context menu ────────────────────────────────────────────────────────────
    def open_agent_menu(self, name: str, *, sentinel: Optional[str] = None) -> None:
        """Right-click an agent by name and wait for its context menu to mount.

        Delegates to :meth:`HarnessMixin.open_named_context_menu`: the agent id is
        re-resolved by name on every poll (a save reloads the store), and the
        right-click is dispatched on the ``agent-header`` element — the actual
        ``ContextMenu.Trigger`` — only once it is in the DOM.

        The menu renders a *different* item set by connection state, so the
        readiness ``sentinel`` differs too: the default ``context-agent-connect``
        exists only while **disconnected**; pass ``CTX_DISCONNECT`` to wait on the
        **connected** menu. If the sentinel never appears, the open menu is
        dismissed with Escape before the timeout is raised (#6246).
        """
        self.open_named_context_menu(
            resolve=lambda: self.find_agent(name),
            testid_for=self.agent_header_testid,
            sentinel=sentinel or self.CTX_CONNECT,
            what=f"the {name!r} agent context menu",
        )

    def agent_menu_action(
        self, name: str, action_test_id: str, *, sentinel: Optional[str] = None
    ) -> None:
        """Right-click an agent by name and click a context-menu action.

        ``sentinel`` selects which menu variant to wait for; it defaults to the
        clicked action itself, which is correct for actions that only appear in
        one state (e.g. Disconnect / New Shell Session on a connected agent).
        """
        self.open_agent_menu(name, sentinel=sentinel or action_test_id)
        try:
            self.driver.click(action_test_id)
        except Exception:
            # Never leave the menu open over the window (#6246); the failed
            # sentinel wait is dismissed in ``open_named_context_menu``.
            self.dismiss_context_menu()
            raise

    def connect_agent(self, name: str) -> None:
        """Trigger a connect on an agent via its context menu."""
        self.agent_menu_action(name, self.CTX_CONNECT)

    def disconnect_agent(self, name: str) -> None:
        """Trigger a disconnect on a connected agent via its context menu."""
        self.agent_menu_action(name, self.CTX_DISCONNECT)

    def open_agent_setup(self, name: str) -> None:
        """Open the agent-setup wizard via the agent's context menu."""
        self.agent_menu_action(name, self.CTX_SETUP)

    def new_shell_session(self, name: str) -> None:
        """Create a (non-persistent) shell session under a connected agent."""
        self.agent_menu_action(name, self.CTX_NEW_SHELL)

    # ── live-connection state ────────────────────────────────────────────────────
    def agent_connection_state(self, name: str) -> Optional[str]:
        """The ``connectionState`` of an agent (``connected`` / ``disconnected`` / …)."""
        agent = self.find_agent(name)
        return agent.get("connectionState") if agent else None

    #: The global SSH host-key trust prompt (#1959) and its "Accept for host"
    #: button (see ``PasswordPromptUi.accept_host_key_prompt``).
    HOSTKEY_PROMPT = "ssh-hostkey-prompt"
    HOSTKEY_ACCEPT_REMEMBER = "ssh-hostkey-accept-remember"

    def wait_agent_connected(
        self, name: str, *, timeout: float = 40.0, accept_host_keys: bool = True
    ) -> dict[str, Any]:
        """Wait until an agent reaches the ``connected`` state and return it.

        A live connect runs an SSH handshake and an agent handshake, so this is
        slower than a plain store update — hence the generous default timeout.

        The agent's SSH transport raises the host-key trust prompt (#1959) the
        first time a fresh test app meets the agent host — after the password
        prompt, mid-handshake. Unanswered, the connect hangs until the wait
        times out (the 2026-10-06 nightly: every live-agent suite stalled on
        it). With ``accept_host_keys`` (the default) any such prompt seen while
        waiting is accepted with "Accept for host", so later connects in the
        same app are not re-prompted.
        """

        def connected():
            if accept_host_keys and self.driver.exists(self.HOSTKEY_PROMPT):
                self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
                return None
            agent = self.find_agent(name)
            return agent if agent and agent.get("connectionState") == "connected" else None

        return self.wait(
            connected,
            what=f"agent {name!r} to reach the connected state",
            timeout=timeout,
        )

    def agent_available_shells(self, name: str) -> list[str]:
        """The shells the connected agent reported in its capabilities."""
        agent = self.find_agent(name) or {}
        capabilities = agent.get("capabilities") or {}
        shells = capabilities.get("availableShells")
        return [s for s in shells if isinstance(s, str)] if isinstance(shells, list) else []

    def _agent_keyed_dicts(self, region_key: str, agent_id: str) -> list[dict[str, Any]]:
        """The dict entries of a ``Record<agentId, list>`` map in the agents region.

        Region-authoritative (#2409): the per-agent lists live under the raw
        ``agents``-region keys (``sessions`` / ``definitions`` / ``folders``), not
        the old ``appStore`` slices, so this reads the region cache (#2479).
        """
        value = self.projection_region_cache(AGENTS_REGION).get(region_key)
        items = value.get(agent_id) if isinstance(value, dict) else None
        return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []

    # ── agent-side sessions ──────────────────────────────────────────────────────
    def agent_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        """The live sessions the agent reports for ``agent_id`` (region ``sessions``)."""
        return self._agent_keyed_dicts("sessions", agent_id)

    # ── saved definitions + persistent sessions ─────────────────────────────────
    def agent_definitions(self, agent_id: str) -> list[dict[str, Any]]:
        """Saved connection definitions under ``agent_id`` (region ``definitions``)."""
        return self._agent_keyed_dicts("definitions", agent_id)

    def delete_agent_definition(self, agent_id: str, def_id: str, *, timeout: float = 30.0) -> None:
        """Delete a saved definition under a connected agent, the user's way (#7524).

        Right-clicks its row, picks Delete and confirms, then waits until the
        agent no longer lists it. A product run uses it to remove the agent-side
        connections it saved, which otherwise pile up in the agent's tree.
        """
        row = f"agent-definition-{def_id}"

        def opened_and_clicked() -> bool:
            if not self.driver.exists(row):
                return False
            self.driver.press_key("Escape", row)
            self.driver.scroll_into_view(row)
            self.driver.context_menu(row)
            if not self.driver.exists(self.CTX_DEF_DELETE):
                return False
            self.driver.click(self.CTX_DEF_DELETE)
            return True

        self.wait(opened_and_clicked, timeout=timeout, what=f"the Delete item of {def_id}")
        self.wait(
            lambda: self.driver.exists(self.CONFIRM_DEF_DELETE),
            timeout=timeout,
            what="the delete-connection confirm dialog",
        )
        self.driver.click(self.CONFIRM_DEF_DELETE)
        self.wait(
            lambda: all(d.get("id") != def_id for d in self.agent_definitions(agent_id)),
            timeout=timeout,
            what=f"the agent to drop the definition {def_id}",
        )

    def create_agent_definition(
        self,
        agent_name: str,
        def_name: str,
        *,
        persistent: bool = False,
        session_type: Optional[str] = None,
        fields: Optional[dict[str, str]] = None,
        selects: Optional[dict[str, str]] = None,
        description: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create a saved connection definition under a connected agent.

        Opens the agent-definition editor via "New Connection". Without
        ``session_type`` it keeps the default session type (the agent's first
        reported type — a shell on a Linux agent); with one (e.g. ``"serial"``)
        it selects that type, waiting for the option to load from the agent's
        capabilities. ``fields`` are typed into the type's ``field-<key>``
        inputs (e.g. ``{"port": "/dev/ttyUSB0"}``; the serial port field is an
        editable combobox, so any device path can be typed). ``selects`` picks
        options in the type's ``field-<key>`` selects before any field is
        typed, since a select can reveal fields (e.g. ``{"authMethod":
        "password"}`` shows telnet's Username and Password). It optionally
        toggles the persistent switch, saves, and returns the saved definition
        once it lands in ``agentDefinitions``. ``description`` fills the
        optional one-line description, shown only for an agent that stores it
        (``connectionDescription``, #5769).
        """
        agent = self.require_agent(agent_name)
        self.agent_menu_action(agent_name, self.CTX_NEW_CONNECTION)
        self.wait(
            lambda: self.driver.exists(self.DEF_EDITOR_NAME), what="the agent-definition editor"
        )
        self.driver.type(self.DEF_EDITOR_NAME, def_name)
        if description is not None:
            self.driver.type("connection-editor-description-input", description)
        if session_type is not None:

            def selected() -> bool:
                # Raises (and so retries) until the option has loaded.
                self.driver.select(self.DEF_EDITOR_TYPE, session_type)
                return True

            self.wait(selected, what=f"the agent's {session_type!r} session type option")
        for key, value in (selects or {}).items():
            field = f"field-{key}"
            self.wait(
                lambda field=field: self.driver.exists(field),
                what=f"the agent-definition {key!r} select",
            )
            self.driver.select(field, value)
        for key, value in (fields or {}).items():
            field = f"field-{key}"
            self.wait(
                lambda field=field: self.driver.exists(field),
                what=f"the agent-definition {key!r} field",
            )
            self.driver.type(field, value)
        if persistent:
            self.driver.click(self.DEF_EDITOR_PERSISTENT)
        self.driver.click(self.DEF_EDITOR_SAVE)
        return self.wait(
            lambda: next(
                (
                    d
                    for d in self.agent_definitions(agent["id"])
                    if d.get("name") == def_name
                ),
                None,
            ),
            what=f"the saved agent definition {def_name!r}",
        )

    def persistent_session_state(self, agent_id: str, def_id: str) -> Optional[str]:
        """The ``state`` of the persistent session for ``agent_id:def_id``, if any."""
        value = self.driver.get_state("persistentSessions")
        if not isinstance(value, dict):
            return None
        entry = value.get(f"{agent_id}:{def_id}")
        return entry.get("state") if isinstance(entry, dict) else None

    def start_persistent_session(self, def_id: str) -> None:
        """Start a persistent session via a definition's inline start button.

        The button is scrolled into view first: at the agents list's bottom
        edge it sits under its own scroll container, and the click refuses a
        covered target (#6710).
        """
        button = f"persistent-start-{def_id}"
        self.driver.scroll_into_view(button)
        self.driver.click(button)

    def wait_persistent_running(
        self, agent_id: str, def_id: str, *, timeout: float = 40.0
    ) -> None:
        """Wait until the persistent session for ``agent_id:def_id`` is live.

        ``running`` (or ``attached`` once a tab attaches) is the backend-confirmed
        live state — the store only transitions there off the
        ``persistent-session-state-changed`` event, not synchronously on start.
        """
        self.wait(
            lambda: self.persistent_session_state(agent_id, def_id)
            in ("running", "attached"),
            what=f"persistent session {agent_id}:{def_id} to reach the running state",
            timeout=timeout,
        )

    def open_persistent_definition(self, def_id: str) -> None:
        """Double-click a persistent definition's sidebar row (start + attach a tab).

        A non-persistent definition opens the same way: the double-click opens
        a plain tab on a new agent session.
        """
        self.driver.double_click(f"agent-definition-{def_id}")

    def persistent_dot_is_green(self, def_id: str) -> bool:
        """Whether the definition's background-session mark shows a live session.

        The row's one mark after its name (#8148) carries the run state in
        ``data-run-state``: ``running`` / ``attached`` are live; a stopped or
        never-started session reads ``stopped``.
        """
        state = self.driver.get_attribute(f"persistent-badge-{def_id}", "data-run-state") or ""
        return state in ("running", "attached")

    # ── a failed connect: the reason row (#6160, #6184) ────────────────────────
    def reason_testid(self, agent_id: str) -> str:
        """The reason row a failed connect shows under the agent's header."""
        return self.REASON.format(agent_id=agent_id)

    def reason_step_testid(self, agent_id: str, step: str) -> str:
        """A next step on the reason row: ``setup``, ``update``, ``edit``,
        ``force-reconnect`` or ``details``."""
        return self.REASON_STEP.format(step=step, agent_id=agent_id)

    def wait_connect_failure(self, name: str, *, accept_host_keys: bool = True) -> str:
        """Wait for agent ``name``'s failed connect and return its reason row text.

        A failed connect opens no dialog (#6184): the row under the header says
        why, with its next steps. A connect that reaches the SSH handshake raises
        the host-key trust prompt (#1959) the first time this app meets the host,
        after the password prompt. Unanswered, the handshake stalls until the
        prompt times out and the connect fails with "Unknown server key" instead
        of the error the test set out to provoke, and its late failures leak
        into the next test (the 2026-10-08 nightly, #4017). With
        ``accept_host_keys`` (the default) any such prompt seen while waiting is
        accepted with "Accept for host", like :meth:`wait_agent_connected`.
        """
        agent_id = self.require_agent(name)["id"]
        row = self.reason_testid(agent_id)

        def reason() -> Optional[str]:
            if accept_host_keys and self.driver.exists(self.HOSTKEY_PROMPT):
                self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
                return None
            if not self.driver.exists(row):
                return None
            return self.driver.get_text(row) or None

        return self.wait(reason, what=f"the reason row of {name!r}")

    def has_failure_step(self, name: str, step: str) -> bool:
        """Whether agent ``name``'s reason row offers ``step``."""
        agent = self.find_agent(name)
        return bool(agent) and self.driver.exists(self.reason_step_testid(agent["id"], step))

    def click_failure_step(self, name: str, step: str) -> None:
        """Wait for ``step`` on agent ``name``'s reason row and click it."""
        testid = self.reason_step_testid(self.require_agent(name)["id"], step)
        self.wait(lambda: self.driver.exists(testid), what=f"{step!r} on the reason row of {name!r}")
        self.driver.click(testid)

    def open_connect_failure_details(self, name: str) -> str:
        """Open the full error from the reason row's Show error; return the dialog title."""
        self.click_failure_step(name, "details")
        return self.wait(
            lambda: self.driver.get_text(self.ERROR_TITLE) if self.connection_error_present()
            else None,
            what="the connection-error title",
        )

    # ── the connection-error dialog (opened from Details) ─────────────────────
    def connection_error_present(self) -> bool:
        return self.driver.exists(self.ERROR_TITLE)

    def connection_error_message(self) -> str:
        """The user-facing message line of the open connection-error dialog."""
        return self.driver.get_text(self.ERROR_MESSAGE)

    def dismiss_connection_error(self) -> None:
        """Wait for the Details dialog, click Close, and wait for it to go."""
        self.wait(self.connection_error_present, what="the connection-error dialog")
        self.driver.click(self.ERROR_CLOSE)
        self.wait(
            lambda: not self.connection_error_present(),
            what="the connection-error dialog to close",
        )

    def dismiss_connection_error_if_present(self) -> None:
        """Close the connection-error dialog if it happens to be open (for teardown).

        Unlike :meth:`dismiss_connection_error`, never waits for the dialog — a
        no-op when none is showing, so it is safe in an unconditional cleanup.
        """
        if self.connection_error_present():
            self.driver.click(self.ERROR_CLOSE)

    # ── setup wizard ────────────────────────────────────────────────────────────
    def setup_ready(self) -> bool:
        """Whether the setup wizard finished arch detection and shows its form.

        Checks a *form-phase* field (the arch select) rather than the Submit/Cancel
        buttons — those render in every phase (detecting / error / ready), so they
        are not a readiness signal; the form fields appear only once detection
        succeeds.
        """
        return self.driver.exists(self.SETUP_ARCH)

    def open_setup_details(self) -> None:
        """Unfold the setup form's Details: the build and the install path (#9936).

        On a detected, supported host they sit folded behind Details; a click on
        its summary opens it. A no-op when it is already open (it opens by itself
        for an unsupported processor or a local file).
        """
        if self.driver.get_attribute(self.SETUP_DETAILS, "open") is None:
            self.driver.click(self.SETUP_DETAILS_SUMMARY)
            self.wait(
                lambda: self.driver.get_attribute(self.SETUP_DETAILS, "open") is not None,
                what="the setup form's Details to open",
            )

    def set_setup_install_path(self, path: str) -> None:
        """Type ``path`` into the setup form's install path, unfolding Details first."""
        self.open_setup_details()
        self.driver.type(self.SETUP_REMOTE_PATH, path)

    def wait_setup_ready(self, *, timeout: float = 40.0) -> None:
        """Wait until the setup wizard finished arch detection, accepting host keys.

        Detection opens an SSH session to the agent host, so the first meeting of
        a fresh test app with that host raises the host-key trust prompt (#1959)
        after the password prompt, mid-handshake. Unanswered, detection hangs and
        the form never appears; any such prompt seen while waiting is accepted
        with "Accept for host", like :meth:`wait_agent_connected` does.
        """

        def ready() -> bool:
            if self.driver.exists(self.HOSTKEY_PROMPT):
                self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
                return False
            return self.setup_ready()

        self.wait(ready, what="the agent-setup form after arch detection", timeout=timeout)

    def wait_setup_form(self, password: str, *, timeout: float = 60.0) -> None:
        """Wait for the setup form, answering the prompts its SSH session raises.

        Arch detection opens an SSH session to the agent host: its password
        prompt is answered with ``password`` and a host-key prompt accepted.
        """

        def ready() -> bool:
            if getattr(self, "password_prompt_open")():
                getattr(self, "handle_password_prompt")(password)
                return False
            if self.driver.exists(self.HOSTKEY_PROMPT):
                self.driver.click(self.HOSTKEY_ACCEPT_REMEMBER)
                return False
            return self.setup_ready()

        self.wait(ready, what="the agent-setup form after arch detection", timeout=timeout)

    def start_local_agent_setup(self, binary_path: str) -> None:
        """From the ready setup form, pick a local binary and click Start Setup.

        Waits until the setup has started: the dialog shows its running phase
        (the live-step row with the Cancel Setup button) once the backend opened
        the setup SSH session, and closes itself when the background steps are
        done. A fast local upload ends the running phase within a second (a
        46 MB binary in 0.5 s on Linux, #6353), so the closed dialog counts too:
        Start Setup is gone either way, and the setup tab reports the outcome.
        """
        self.driver.click(self.SETUP_SOURCE_LOCAL)
        self.wait(
            lambda: self.driver.exists(self.SETUP_BINARY_PATH),
            what="the local-binary path field",
        )
        self.driver.type(self.SETUP_BINARY_PATH, binary_path)
        # A local file is not verified by termiHub: Start Setup stays disabled
        # until the user confirms it (#7672). The notice renders once a path is set.
        self.wait(
            lambda: self.driver.exists(self.SETUP_ALLOW_UNVERIFIED),
            what="the unverified-binary confirmation",
        )
        self.submit_agent_setup()
        self.wait(
            lambda: self.driver.exists(self.SETUP_CANCEL_RUNNING)
            or not self.driver.exists(self.SETUP_SUBMIT),
            what="the agent setup to start",
            timeout=40.0,
        )

    def confirm_unverified_binary_if_shown(self) -> None:
        """Tick the "install this unverified binary" box if the form shows it.

        A local-file source (and only that) asks the user to confirm a binary no
        termiHub key verified before Start Setup is enabled (#7672). A no-op when
        the box is absent or already ticked.
        """
        if not self.driver.exists(self.SETUP_ALLOW_UNVERIFIED):
            return
        if self.driver.get_attribute(self.SETUP_ALLOW_UNVERIFIED, "data-state") != "checked":
            self.driver.click(self.SETUP_ALLOW_UNVERIFIED)

    def submit_agent_setup(self) -> None:
        """Click Start Setup, confirming an unverified local binary first (#7672)."""
        self.confirm_unverified_binary_if_shown()
        self.driver.click(self.SETUP_SUBMIT)

    def cancel_running_agent_setup(self) -> None:
        """Click Cancel Setup on a running setup and wait for the dialog to close."""
        self.driver.click(self.SETUP_CANCEL_RUNNING)
        self.wait(
            lambda: not self.driver.exists(self.SETUP_CANCEL_RUNNING),
            what="the agent-setup dialog to close after Cancel Setup",
        )

    def cancel_agent_setup(self) -> None:
        """Cancel the agent-setup dialog and wait for it to close."""
        self.driver.click(self.SETUP_CANCEL)
        self.wait(
            lambda: not self.driver.exists(self.SETUP_CANCEL),
            what="the agent-setup dialog to close",
        )

    def close_agent_setup_if_present(self) -> None:
        """Close the agent-setup dialog if one is open (for teardown, #6880).

        A failed attempt can leave the dialog open (a running setup, or the
        form with its "Setup failed" error); its overlay then covers the next
        attempt's buttons. A running setup is cancelled first; a no-op when no
        dialog is showing.
        """
        if self.driver.exists(self.SETUP_CANCEL_RUNNING):
            self.cancel_running_agent_setup()
        if self.driver.exists(self.SETUP_CANCEL):
            self.cancel_agent_setup()

    # ── deferred-update banner ──────────────────────────────────────────────────
    def announce_agent_update(
        self,
        agent_id: str,
        *,
        available_version: str,
        current_version: str = "0.1.0",
        staged: bool = True,
    ) -> None:
        """Raise the backend's ``agent-update-available`` event for ``agent_id``.

        This is the **only** producer of the banner's store state: a live agent
        announces a staged update from its 24h self-update timer (behind
        ``--allow-self-update``), and the notification is not replayed on attach —
        so no UI gesture can surface the banner and the event must be injected
        (see :meth:`BridgeDriver.emit_event`, #1545).

        The payload mirrors the backend's wire shape exactly — ``agent_id`` is
        snake_case while the version fields are camelCase (``services/events.ts``
        ``onAgentUpdateAvailable``) — so the app's real ``listen`` subscription and
        the ``useAgentUpdateEvents`` folding hook are exercised, not bypassed.
        """
        self.driver.emit_event(
            "agent-update-available",
            {
                "agent_id": agent_id,
                "currentVersion": current_version,
                "availableVersion": available_version,
                "staged": staged,
            },
        )

    def agent_update_banner_testid(self, agent_id: str) -> str:
        return f"{self.UPDATE_BANNER}-{agent_id}"

    def agent_update_banner_present(self, agent_id: str) -> bool:
        return self.driver.exists(self.agent_update_banner_testid(agent_id))

    def agent_update_banner_text(self, agent_id: str) -> str:
        return self.driver.get_text(self.agent_update_banner_testid(agent_id))

    def wait_agent_update_banner(self, agent_id: str, *, timeout: float = 10.0) -> str:
        """Wait for the deferred-update banner to render and return its text.

        The event crosses the Tauri bus asynchronously, so the banner appears a
        tick or two after :meth:`announce_agent_update` returns.
        """
        self.wait(
            lambda: self.agent_update_banner_present(agent_id),
            what=f"the deferred-update banner for agent {agent_id}",
            timeout=timeout,
        )
        return self.agent_update_banner_text(agent_id)

    def agent_update_banner_session_names(self, agent_id: str) -> list[str]:
        """The session names in the strip's collapsed list (#7039), in order.

        Reads ``textContent``, so the list need not be opened first.
        """
        names: list[str] = []
        while True:
            item = f"{self.UPDATE_BANNER_SESSION}-{agent_id}-{len(names)}"
            if not self.driver.exists(item):
                return names
            names.append(self.driver.get_text(item).strip())

    def wait_no_agent_update_banner(self, agent_id: str, *, timeout: float = 10.0) -> None:
        self.wait(
            lambda: not self.agent_update_banner_present(agent_id),
            what=f"the deferred-update banner for agent {agent_id} to go",
            timeout=timeout,
        )

    def agent_update_state(self, agent_id: str) -> Optional[dict[str, Any]]:
        """The store's folded ``agentUpdates[agent_id]`` record, if any.

        Reads the whole map and indexes here rather than asking for the
        ``agentUpdates.<id>`` path: an unresolved path is a ``BridgeError``, not a
        ``None``, and "no update announced yet" is an expected state this must be
        able to report (mirrors :meth:`persistent_session_state`).
        """
        value = self.driver.get_state("agentUpdates")
        if not isinstance(value, dict):
            return None
        entry = value.get(agent_id)
        return entry if isinstance(entry, dict) else None

    def dismiss_agent_update_banner(self, agent_id: str) -> None:
        """Click the banner's "Later" and wait for it to disappear."""
        self.driver.click(f"{self.UPDATE_BANNER_DISMISS}-{agent_id}")
        self.wait_no_agent_update_banner(agent_id)

    def apply_agent_update_now(self, agent_id: str) -> None:
        """Click the strip's apply button (does not wait for an outcome).

        It reads "Restart agent and update" on an idle agent and "Update when
        sessions close" while sessions are open (#7039); then it asks first (#5821); this
        confirms that dialog when it appears.

        Fires the ``requestAgentDeferredUpdate`` desktop command against the live
        agent's ``agent.request_deferred_update`` RPC. On a *busy* agent the RPC
        defers (``applied: false``) and the strip turns into the one-line waiting
        note with Cancel (#7126); the caller waits on that with
        :meth:`wait_agent_update_waiting`.
        """
        self.driver.click(f"{self.UPDATE_BANNER_APPLY}-{agent_id}")
        confirm = f"{self.UPDATE_CONFIRM}-{agent_id}-confirm"
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            if self.driver.exists(confirm):
                self.driver.click(confirm)
                return
            if not self.agent_update_banner_present(agent_id):
                return
            time.sleep(0.1)

    def agent_update_waiting(self, agent_id: str) -> Optional[dict[str, Any]]:
        """The store's ``agentUpdatesWaiting[agent_id]`` record, if any (#7126).

        Set only once the agent answered an update request: ``phase`` is
        ``"waiting"`` when the RPC deferred (``applied: false``) and
        ``"applying"`` when the agent restarts into it now. An errored request
        sets nothing, so a ``waiting`` record is the deferred branch's proof.
        """
        value = self.driver.get_state("agentUpdatesWaiting")
        if not isinstance(value, dict):
            return None
        entry = value.get(agent_id)
        return entry if isinstance(entry, dict) else None

    def wait_agent_update_waiting(self, agent_id: str, *, timeout: float = 20.0) -> str:
        """Wait for a deferred update's waiting note (#7126); return its text.

        The strip stays up after a deferred request, as a one-line note ("Updates
        to vX when the last session closes.") with Cancel instead of the apply
        button. Waits for the store record and the rendered note together.
        """
        note = f"{self.UPDATE_BANNER_NOTE}-{agent_id}"
        self.wait(
            lambda: (self.agent_update_waiting(agent_id) or {}).get("phase") == "waiting"
            and self.driver.exists(note),
            what=f"the waiting note of agent {agent_id}'s deferred update",
            timeout=timeout,
        )
        return self.driver.get_text(note)

    def agent_update_dismissed(self, agent_id: str) -> bool:
        """Whether the banner for ``agent_id`` is flagged dismissed in the store.

        Reads ``agentUpdatesDismissed[agent_id]``, which the strip's "Later" sets.
        A fresh announcement clears it, so a still-dismissed agent after a
        reconnect proves nothing new was announced. (A deferred Apply Now no
        longer dismisses: it leaves the waiting note, see
        :meth:`wait_agent_update_waiting`.)
        """
        value = self.driver.get_state("agentUpdatesDismissed")
        return bool(value.get(agent_id)) if isinstance(value, dict) else False


def _replace_with_retry(src: Path, dest: Path, *, attempts: int = 20) -> None:
    """``os.replace`` that retries while the app has ``dest`` open (Windows)."""
    for attempt in range(attempts):
        try:
            os.replace(src, dest)
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.1)
