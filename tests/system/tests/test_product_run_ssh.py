"""Product run, phase 2: SSH — auth methods, host keys, jump host, drops (#5535).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Every check is a recorded step with a window capture and an
``expect`` line for the UI review
(:class:`~termihub_harness.product_run.ProductRunUi`).

The hosts are the run's own (:mod:`termihub_harness.product_run.hosts`): the
native sshd fixture (key auth, a jump-host bastion, server-side drops) and,
when a container runtime already works, the Docker password and two-factor
hosts. A private ``ssh-agent`` holds the fixture's client key for agent auth;
the app never sees the user's agent, keys or ``~/.ssh``. The optional
Raspberry Pi from ``product-run.local.json`` is a read-only real-device leg.

Steps (in order): host-key prompt contents, key login, remembered key,
changed-key warning + Reject, passphrase key, agent auth, password,
keyboard-interactive, jump host, server-side drop + Reconnect, bastion drop +
auto-reconnect, Raspberry Pi, duplicate-session tab labels + the sidebar
selection following the active tab (#5642, #5667).
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Callable, ClassVar

import pytest

from termihub_harness import (
    SSH_HOST,
    SSH_KEY_PASSPHRASE,
    SSH_KEY_PASSPHRASE_PATH,
    SSH_KEY_PATH,
    SSH_MFA_OTP,
    SSH_MFA_PORT,
    SSH_PASSWORD,
    SSH_PASSWORD_PORT,
    SSH_USERNAME,
    ConnectionsUi,
    CredentialStoreUi,
    JumpHostUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    connection_item_testid,
    folder_toggle_testid,
    known_hosts,
    unique_name,
)
from termihub_harness.native_ssh import NativeBastionControl, NativeSshServerControl
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.editor_layout import (
    measure_connection_editor,
    measure_editor_footer,
    measure_editor_layout,
)
from termihub_harness.product_run.hostkey_emphasis import enter_default_problems
from termihub_harness.product_run.grades import (
    connection_editor_layout_problems,
    editor_layout_problems,
    editor_primary_problems,
)
from termihub_harness.product_run.hosts import (
    COMPOSE_MFA,
    COMPOSE_PASSWORD,
    host_key_fingerprint,
)
from termihub_harness.product_run.ssh_steps import (
    HOSTKEY_ACCEPT_REMEMBER,
    HOSTKEY_REJECT,
    SshPhaseUi,
    key_blob,
)

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only"),
]

MASTER_PASSWORD = "product-run-master-pw"
#: Budget for a dropped tab's auto-reconnect loop (it backs off up to 30 s).
RECONNECT_TIMEOUT = 150.0


class TestProductRunSsh(
    ProductRunUi,
    SshPhaseUi,
    JumpHostUi,
    CredentialStoreUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SystemTest,
):
    phase = "SSH"
    request_timeout = 90.0

    # ── hosts ────────────────────────────────────────────────────────────────
    def test_00_hosts(self):
        with self.step(
            "ssh.hosts",
            "The run's SSH hosts are up (native sshd + bastion; Docker hosts if a runtime works)",
            expect="the main window with an empty tab strip",
        ):
            native = self.need_native()
            t = native.target
            self.evidence(f"native sshd 127.0.0.1:{t.port} as {t.username}, bastion :{t.jump_port}")
            self.evidence(f"session HOME {native.session_home}")
            for service in (COMPOSE_PASSWORD, COMPOSE_MFA):
                self.evidence(f"{service}: {self.hosts.compose.missing(service) or 'up'}")
            self.evidence(f"ssh-agent: {self.hosts.agent_reason or 'private agent with the client key'}")
            assert t.jump_port, "the fixture started no bastion"

    #: Host-key layout problems measured while each screen was up, graded by
    #: ``test_10b_hostkey_layout`` (#5662). Class-level: pytest makes a new
    #: instance per test.
    _hostkey_layout: ClassVar[dict[str, list[str]]] = {}

    def _measure_hostkey_layout(self, screen: str, measure: Callable[[], list[str]]) -> None:
        """Record ``screen``'s layout problems; a layout slip never fails the step itself."""
        try:
            problems = measure()
        except Exception as exc:  # noqa: BLE001 - graded later, never fails this step
            problems = [f"could not measure: {exc}"]
        type(self)._hostkey_layout[screen] = problems
        self.evidence(f"{screen} layout: {problems or 'ok'}")

    #: Button-emphasis problems per host-key screen, graded by
    #: ``test_10c_hostkey_emphasis`` (#5751).
    _hostkey_emphasis: ClassVar[dict[str, list[str]]] = {}

    def _measure_hostkey_emphasis(self, screen: str, measure: Callable[[], list[str]]) -> None:
        """Record ``screen``'s emphasis problems; a slip never fails the step itself."""
        try:
            problems = measure()
        except Exception as exc:  # noqa: BLE001 - graded later, never fails this step
            problems = [f"could not measure: {exc}"]
        type(self)._hostkey_emphasis[screen] = problems
        self.evidence(f"{screen} emphasis: {problems or 'ok'}")

    #: Unsafe verdict layout per host-key screen, graded by
    #: ``test_10d_hostkey_changed_safe`` (#5826).
    _hostkey_safe: ClassVar[dict[str, list[str]]] = {}

    def _measure_hostkey_safe(self, screen: str, measure: Callable[[], list[str]]) -> None:
        """Record ``screen``'s verdict-layout problems; a slip never fails the step itself."""
        try:
            problems = measure()
        except Exception as exc:  # noqa: BLE001 - graded later, never fails this step
            problems = [f"could not measure: {exc}"]
        type(self)._hostkey_safe[screen] = problems
        self.evidence(f"{screen} safe layout: {problems or 'ok'}")

    #: Connection-name + comparison-aid problems per host-key screen, graded by
    #: ``test_10e_hostkey_compare`` (#5862).
    _hostkey_compare: ClassVar[dict[str, list[str]]] = {}

    def _measure_hostkey_compare(self, screen: str, measure: Callable[[], list[str]]) -> None:
        """Record ``screen``'s comparison problems; a slip never fails the step itself."""
        try:
            problems = measure()
        except Exception as exc:  # noqa: BLE001 - graded later, never fails this step
            problems = [f"could not measure: {exc}"]
        type(self)._hostkey_compare[screen] = problems
        self.evidence(f"{screen} compare: {problems or 'ok'}")

    def _trusted(self, port: int) -> list[str]:
        """Fingerprints termiHub remembered for ``127.0.0.1:<port>`` (Accept for host)."""
        path = self.config_dir / "ssh_known_hosts.json"
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        return list(doc.get(f"{SSH_HOST}:{port}", []))

    # ── host key + key auth ──────────────────────────────────────────────────
    def test_01_host_key_and_key_login(self):
        name = unique_name("pr-ssh-key")
        with self.step(
            "ssh.hostkey.prompt",
            "First connect asks to trust the host key, showing the connection, host, type and the"
            " server's fingerprint",
            expect=(
                "the 'trust this host' dialog naming the connection, 127.0.0.1 and its port,"
                " ED25519 and a SHA256 fingerprint in groups of four"
            ),
            screenshot=False,
        ):
            native = self.need_native()
            port = native.target.port
            want = host_key_fingerprint(native.host_pubkey) if native.host_pubkey else None
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), connect=True,
            )
            shown = self.wait_hostkey_prompt()
            self.shot(label=None)
            self._measure_hostkey_layout("first-contact prompt", self.hostkey_layout_problems)
            self._measure_hostkey_emphasis(
                "first-contact prompt", lambda: self.hostkey_emphasis_problems(changed=False)
            )
            self._measure_hostkey_compare(
                "first-contact prompt",
                lambda: self.hostkey_compare_problems(connection=name, changed=False),
            )
            self.evidence(f"prompt: {shown}")
            self.evidence(f"server fingerprint (ssh-keygen): {want}")
            assert str(port) in shown["host"], f"host line {shown['host']!r} lacks port {port}"
            assert "ed25519" in shown["type"].lower(), shown["type"]
            assert want and want in shown["fingerprint"], (
                f"prompt fingerprint {shown['fingerprint']!r} is not the server's {want!r}"
            )
            assert "mitm" not in shown, "a first-seen host must not show the changed-key warning"
        with self.step(
            "ssh.key.login",
            "Accept for host: the key-auth session opens a shell",
            expect="an SSH tab with a shell prompt and the echoed marker",
        ):
            self.require("ssh.hostkey.prompt")
            self.answer_hostkey_prompt(HOSTKEY_ACCEPT_REMEMBER)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            self.evidence(self.echo_round_trip(tab_id, "PR_SSH_KEY_LOGIN_OK"))
            assert not self.password_prompt_open(), "key auth asked for a password"
            # Every SSH tab shows the SSH chip with host:port + auth method (#5628).
            chip = self.driver.get_text("status-bar-ssh") if self.driver.exists("status-bar-ssh") else ""
            title = self.driver.get_attribute("status-bar-ssh", "data-tooltip") or ""
            self.evidence(f"SSH chip: {chip!r}; tooltip {title!r}")
            assert f":{port}" in chip, f"no SSH host:port chip on a key-auth tab: {chip!r}"
            assert "Auth: key" in title, title  # unbound: the chip joins "Auth:" with the method label
        with self.step(
            "ssh.hostkey.remembered",
            "The remembered key is in termiHub's trust store; a second connect does not ask again",
            expect="a second SSH tab with a shell and no trust dialog",
        ):
            self.require("ssh.key.login")
            remembered = self.wait(
                lambda: (lambda fps: fps if want in fps else None)(self._trusted(port)),
                timeout=10.0, what="the remembered fingerprint on disk",
            )
            self.evidence(f"ssh_known_hosts.json for 127.0.0.1:{port}: {remembered}")
            assert want in remembered, f"Accept for host did not remember {want}"
            self.connect_connection(name)
            self.wait(lambda: len([t for t in self.tab_ids() if t]) >= 2, what="a second tab")
            second = [t for t in self.tab_ids() if t != tab_id][-1]
            self.wait_connected(second)
            assert not self.hostkey_prompt_open(), "a remembered host asked again"
            self.evidence(self.echo_round_trip(second, "PR_SSH_KEY_SECOND_OK"))
        self.close_all_tabs()

    def test_02_changed_host_key(self):
        name = unique_name("pr-ssh-changed")
        with self.step(
            "ssh.hostkey.changed",
            "A changed host key shows the warning with both fingerprints; Reject connects nothing",
            expect=(
                "the host-key dialog with the red 'key has changed' warning, the connection's"
                " name, the previously trusted and the now presented fingerprint with their"
                " key types, grouped in fours and each with a different block glyph, a line"
                " saying what changed, and a 'Replace trusted key…' button that asks before"
                " it changes known_hosts, because the old key is there (#7819, #8252)"
            ),
            screenshot=False,
        ):
            native = self.need_native()
            bastion = native.target.jump_port
            wrong_pub = SSH_KEY_PATH.with_name(SSH_KEY_PATH.name + ".pub")
            algorithm, wrong = key_blob(wrong_pub)
            wrong_fp = host_key_fingerprint(wrong_pub)
            known_hosts.trust(SSH_HOST, bastion, algorithm, wrong)
            try:
                self.switch_to_connections_sidebar()
                self.create_ssh_connection(
                    name, host=SSH_HOST, port=bastion, username=native.target.username,
                    auth_method="key", key_path=str(native.client_key), auto_reconnect=False,
                    connect=True,
                )
                shown = self.wait_hostkey_prompt()
                self.shot(label=None)
                self._measure_hostkey_layout("changed-key prompt", self.hostkey_layout_problems)
                self.evidence(f"prompt: {shown}")
                assert "mitm" in shown, "no changed-key warning for a host whose key differs"
                # The previous key lives in known_hosts here; the prompt shows it
                # (with its key type) above the presented one (#5627).
                self.evidence(f"previous fingerprint (ssh-keygen): {wrong_fp}")
                assert wrong_fp and wrong_fp in shown.get("previous", ""), (
                    f"previously trusted fingerprint {shown.get('previous')!r} is not the"
                    f" recorded {wrong_fp!r}"
                )
                assert algorithm in shown.get("previous_type", ""), shown.get("previous_type")
                assert "SHA256:" in shown["fingerprint"], shown["fingerprint"]
                assert wrong_fp not in shown["fingerprint"], "the presented key is the recorded one"
                assert "ed25519" in shown["type"].lower(), shown["type"]
                # The old key is in known_hosts, which termiHub checks first: the
                # replace asks before it changes that file (#7819, #8252).
                assert shown["remember"] == "Replace trusted key…", shown["remember"]
                self._measure_hostkey_emphasis(
                    "changed-key prompt", lambda: self.hostkey_emphasis_problems(changed=True)
                )
                self._measure_hostkey_safe(
                    "changed-key prompt", self.hostkey_changed_safe_problems
                )
                self._measure_hostkey_compare(
                    "changed-key prompt",
                    lambda: self.hostkey_compare_problems(connection=name, changed=True),
                )
                # Reject is the default (#5751): Enter on the focused element
                # answers the prompt as Reject. Fall back to clicking Reject so
                # the step still grades the rejected outcome.
                self.driver.press_key("Enter")
                try:
                    self.wait(lambda: not self.hostkey_prompt_open(), timeout=5.0, what="Enter to reject")
                    closed = True
                except AssertionError:
                    closed = False
                    self.answer_hostkey_prompt(HOSTKEY_REJECT)
                tab_id = self.tab_id_of(name)
                time.sleep(3.0)
                status = self.session_status(tab_id)
                type(self)._hostkey_emphasis["Enter on the changed-key prompt"] = enter_default_problems(
                    closed=closed, connected=status == "connected"
                )
                self.evidence(f"after Reject: session status {status!r}; {self.terminal_tail(tab_id)}")
                assert status != "connected", "Reject still connected"
                kept = known_hosts.known_hosts_file().read_text()
                assert wrong in kept, "Reject replaced the recorded key"
                assert not self._trusted(bastion), "Reject remembered the new key"
                self.shot(label="after-reject")
                self._measure_hostkey_layout("rejected-key screen", self.rejected_screen_problems)
            finally:
                known_hosts.untrust(SSH_HOST, bastion)
        self.close_all_tabs()

    def test_02b_replace_stale_known_hosts_key(self):
        name = unique_name("pr-ssh-kh-replace")
        with self.step(
            "ssh.hostkey.known_hosts_replace",
            "Replace trusted key rewrites only the stale known_hosts entry after a confirm, then connects",
            expect=(
                "a confirmation naming [host]:port, the old and the new fingerprint and the"
                " known_hosts file; after 'Replace key in known_hosts' the tab connects, the"
                " host's entry holds the new key, other entries stay and known_hosts.old"
                " holds the old file (#8252)"
            ),
            screenshot=False,
        ):
            native = self.need_native()
            bastion = native.target.jump_port
            wrong_pub = SSH_KEY_PATH.with_name(SSH_KEY_PATH.name + ".pub")
            algorithm, wrong = key_blob(wrong_pub)
            wrong_fp = host_key_fingerprint(wrong_pub)
            token = known_hosts.trust(SSH_HOST, bastion, algorithm, wrong)
            # Another host's entry with the same key must survive.
            other = known_hosts.trust("other.example", 22, algorithm, wrong)
            file = known_hosts.known_hosts_file()
            backup = file.with_name("known_hosts.old")
            try:
                self.switch_to_connections_sidebar()
                self.create_ssh_connection(
                    name, host=SSH_HOST, port=bastion, username=native.target.username,
                    auth_method="key", key_path=str(native.client_key), auto_reconnect=False,
                    connect=True,
                )
                shown = self.wait_hostkey_prompt()
                assert shown["remember"] == "Replace trusted key…", shown["remember"]
                self.driver.click("ssh-hostkey-accept-remember")
                self.wait(
                    lambda: self.driver.exists("ssh-known-hosts-replace-old"),
                    what="the replace confirmation with the old key",
                )
                host_text = self.driver.get_text("ssh-known-hosts-replace-host").strip()
                old_text = self.driver.get_text("ssh-known-hosts-replace-old").strip()
                new_text = self.driver.get_text("ssh-known-hosts-replace-new").strip()
                file_text = self.driver.get_text("ssh-known-hosts-replace-file").strip()
                self.evidence(f"confirm: {host_text} old={old_text} new={new_text} file={file_text}")
                self.shot(label="confirm")
                assert host_text == token, host_text
                assert old_text == wrong_fp, old_text
                assert new_text == shown["fingerprint"].strip(), new_text
                assert Path(file_text).resolve() == file.resolve(), file_text
                assert wrong in file.read_text(), "the confirmation changed known_hosts"
                self.driver.click("ssh-known-hosts-replace-confirm")
                self.wait(lambda: not self.hostkey_prompt_open(), what="the host-key prompt to close")
                tab_id = self.tab_id_of(name)
                self.wait_connected(tab_id)
                kept = file.read_text().splitlines()
                self.evidence(f"known_hosts after: {kept}")
                by_host = {
                    line.split()[0]: line.split()[2] for line in kept if len(line.split()) >= 3
                }
                assert token in by_host, "the host's entry is gone from known_hosts"
                assert by_host[token] != wrong, "the host's entry still holds the old key"
                assert by_host.get(other) == wrong, "another host's entry was changed"
                assert backup.exists(), "no known_hosts.old backup"
                assert f"{token} {algorithm} {wrong}" in backup.read_text(), "backup lacks the old entry"
                assert self._trusted(bastion), "the new key was not trusted"
            finally:
                known_hosts.untrust(SSH_HOST, bastion)
                known_hosts.untrust("other.example", 22)
                backup.unlink(missing_ok=True)
        self.close_all_tabs()

    # ── other auth methods ───────────────────────────────────────────────────
    def test_03_passphrase_key(self):
        name = unique_name("pr-ssh-passphrase")
        with self.step(
            "ssh.passphrase",
            "A passphrase-protected key asks for the passphrase, then connects",
            expect="an SSH tab with a shell after the passphrase dialog closed",
        ):
            native = self.need_native()
            self.setup_master_password_store(MASTER_PASSWORD)
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="key", key_path=str(SSH_KEY_PASSPHRASE_PATH), save_password=True,
            )
            self.require_connection(name)
            self.connect_connection(name)
            self.wait(self.password_prompt_open, what="the key passphrase prompt")
            self.shot(label="passphrase-prompt")
            # Sentence case, and the prompt names the key it unlocks (#5617).
            title = self.password_prompt_title()
            description = self.password_prompt_description()
            self.evidence(f"prompt title: {title!r}; description: {description!r}")
            assert title == "SSH key passphrase", f"the passphrase prompt is titled {title!r}"
            assert SSH_KEY_PASSPHRASE_PATH.name in description, (
                f"the passphrase prompt does not name the key: {description!r}"
            )
            self.handle_password_prompt(SSH_KEY_PASSPHRASE)
            self.accept_all_hostkeys(timeout=5.0)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            self.evidence(self.echo_round_trip(tab_id, "PR_SSH_PASSPHRASE_OK"))
        self.close_all_tabs()

    def test_04_agent_auth(self):
        name = unique_name("pr-ssh-agent")
        with self.step(
            "ssh.agent",
            "Agent auth signs with the run's private ssh-agent; no prompt",
            expect="an SSH tab with a shell, no password or passphrase dialog",
        ):
            native = self.need_native()
            if self.hosts.agent_reason:
                pytest.skip(self.hosts.agent_reason)
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="agent", connect=True,
            )
            self.accept_all_hostkeys(timeout=5.0)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            assert not self.password_prompt_open(), "agent auth asked for a password"
            self.evidence(self.echo_round_trip(tab_id, "PR_SSH_AGENT_OK"))
            title = self.driver.get_attribute("status-bar-ssh", "data-tooltip") or ""
            self.evidence(f"SSH chip tooltip: {title!r}")
            assert "Auth: SSH agent" in title, f"no SSH chip on an agent-auth tab: {title!r}"  # unbound: the chip joins "Auth:" with the method label
        self.close_all_tabs()

    def test_05_password(self):
        name = unique_name("pr-ssh-password")
        with self.step(
            "ssh.password",
            "Password auth: the prompt takes the password and the session opens",
            expect="an SSH tab on the Docker password host with a shell",
        ):
            self.need_compose(COMPOSE_PASSWORD)
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME, connect=True
            )
            self.wait(self.password_prompt_open, what="the password prompt")
            self.shot(label="password-prompt")
            # Titled after the transport, sentence case (#5617).
            title = self.password_prompt_title()
            self.evidence(f"prompt title: {title!r}")
            assert title == "SSH password", f"the SSH password prompt is titled {title!r}"
            self.handle_password_prompt(SSH_PASSWORD)
            self.accept_all_hostkeys(timeout=10.0)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            self.evidence(self.echo_round_trip(tab_id, "PR_SSH_PASSWORD_OK"))
        self.close_all_tabs()

    def test_06_keyboard_interactive(self):
        name = unique_name("pr-ssh-mfa")
        with self.step(
            "ssh.kbd-interactive",
            "Two-factor host: the SSH authentication dialog asks the code and the session opens",
            expect="the 'SSH authentication' dialog with a Verification code field",
            screenshot=False,
        ):
            self.need_compose(COMPOSE_MFA)
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=SSH_MFA_PORT, username=SSH_USERNAME,
                auth_method="key", key_path=str(SSH_KEY_PATH), connect=True,
            )
            shown = self.wait_kbd_interactive_prompt()
            self.shot(label=None)
            self.evidence(f"dialog: {shown}")
            assert any("code" in label.lower() for label in shown["labels"]), shown
            self.answer_kbd_interactive_prompt(SSH_MFA_OTP)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            self.evidence(self.echo_round_trip(tab_id, "PR_SSH_MFA_OK"))
            # The status-bar monitor runs on the tab's own connection, so the
            # code is never asked a second time (#7424).
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                assert not self.kbd_interactive_prompt_open(), (
                    "a second code dialog opened after the tab connected (#7424)"
                )
                time.sleep(0.2)
            self.shot(label="connected")
        # The status-bar monitor opens its own connection to the 2FA host and
        # asks for a code again (#7424). Left open,
        # that dialog covers the tab bar for every later test in the class.
        self.dismiss_modals()
        self.close_all_tabs()

    # ── jump host + drops ────────────────────────────────────────────────────
    def test_07_jump_host_and_drops(self):
        jump = unique_name("pr-ssh-jump")
        with self.step(
            "ssh.jump",
            "Jump host: the session reaches the target through the bastion",
            expect="an SSH tab through the jump host with a shell",
        ):
            native = self.need_native()
            t = native.target
            self.switch_to_connections_sidebar()
            self.create_jump_host_connection(
                jump, target_host=SSH_HOST, target_port=t.port, bastion_port=t.jump_port,
                key_path=native.client_key, username=t.username, connect=True,
            )
            accepted = self.accept_all_hostkeys(timeout=15.0)
            self.evidence(f"host-key prompts accepted: {accepted}")
            jump_tab = self.tab_id_of(jump)
            self.wait_connected(jump_tab)
            self.evidence(self.echo_round_trip(jump_tab, "PR_SSH_JUMP_OK"))
            gateways = NativeBastionControl(t).gateway_sessions()
            self.evidence(f"bastion connections: {gateways}")
            assert gateways >= 1, "the session did not ride the bastion"
        with self.step(
            "ssh.drop.overlay",
            "A server-side drop shows the disconnect overlay with Reconnect",
            expect="the SSH tab with the disconnect overlay and a Reconnect button",
        ):
            native = self.need_native()
            name = unique_name("pr-ssh-drop")
            control = NativeSshServerControl(native.target)
            # Only this app's connection: parallel workers share the sshd (#6600).
            before = control.session_snapshot(self.app.pid)
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), auto_reconnect=False,
                connect=True,
            )
            drop_tab = self.tab_id_of(name)
            self.wait_connected(drop_tab)
            self.echo_round_trip(drop_tab, "PR_SSH_BEFORE_DROP")
            new = self.wait_for_own_sessions(control, before, what="its sshd session")
            self.evidence(f"killing sshd session(s) {sorted(new)}")
            control.kill_sessions(new)
            self.wait(lambda: self.driver.exists("terminal-disconnect-overlay"), what="the overlay")
            assert self.driver.exists("terminal-disconnect-reconnect-btn"), "no Reconnect button"
            assert self.find_tab(name) is not None, "the drop closed the tab"
        with self.step(
            "ssh.drop.reconnect",
            "Reconnect opens a fresh session in the same tab",
            expect="the same SSH tab with a live shell again and the marker echoed",
        ):
            self.require("ssh.drop.overlay")
            self.driver.click("terminal-disconnect-reconnect-btn")
            self.wait(lambda: not self.driver.exists("terminal-disconnect-overlay"), what="the overlay to close")
            self.wait_connected(drop_tab)
            self.evidence(self.echo_round_trip(drop_tab, "PR_SSH_RECONNECTED_OK"))
            # #5619/#5660: the drop reads as a lost connection, then a reconnect.
            self.assert_drop_marked(drop_tab, "network")
        with self.step(
            "ssh.auto-reconnect",
            "Bastion down: the jump tab notices; bastion back: it reconnects on its own",
            expect="the jump-host tab live again after the bastion restart, scrollback and new output visible",
        ):
            self.require("ssh.jump")
            bastion = NativeBastionControl(self.hosts.native.target)
            self.switch_to_tab(jump_tab)
            try:
                bastion.stop()
                self.wait(
                    lambda: self.session_status(jump_tab) not in (None, "connected"),
                    timeout=60.0, what="the jump tab to notice the drop",
                )
                self.evidence(f"while down: status {self.session_status(jump_tab)!r}")
                self.shot(label="bastion-down")
                # #5619: no bare "agent" (reads as ssh-agent) in the SSH notice.
                self.assert_reconnect_wording()
                bastion.restore()
                self.wait(
                    lambda: self.session_status(jump_tab) == "connected",
                    timeout=RECONNECT_TIMEOUT, what="the jump tab to reconnect",
                )
                self.evidence(self.echo_round_trip(jump_tab, "PR_SSH_AUTO_RECONNECT_OK"))
                # #5620: the buffer held both lines while the pane painted blank —
                # grade what is rendered: the pre-drop line and the new output.
                self.assert_terminal_painted(jump_tab, "PR_SSH_JUMP_OK", "PR_SSH_AUTO_RECONNECT_OK")
                # #5660: a timed marker separates the old session from the new one.
                self.assert_drop_marked(jump_tab, "network")
            finally:
                bastion.restore()
        self.close_all_tabs()

    # ── real device ──────────────────────────────────────────────────────────
    @pytest.mark.hands_on("pi")  # #7639
    def test_08_raspberry_pi(self):
        pi = self.inputs.get("raspberry_pi")
        if pi is None:
            self.not_tested("ssh.raspberry-pi", "Raspberry Pi over SSH (real device)",
                            self.inputs.missing("raspberry_pi") or "no input")
            return
        name = unique_name("pr-ssh-pi")
        with self.step(
            "ssh.raspberry-pi",
            "Raspberry Pi: connect, trust its key, run uname (read-only)",
            expect="an SSH tab on the Raspberry Pi showing the uname line",
        ):
            key = str(pi.get("key_path") or "").strip()
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=str(pi["host"]), port=int(pi.get("port") or 22),
                username=str(pi["user"]), auth_method="key" if key else "password",
                key_path=key or None, connect=True,
            )
            if key:
                shown = self.wait_hostkey_prompt(timeout=60.0)
                self.evidence(f"host-key prompt: {shown}")
                self.shot(label="hostkey")
                self.answer_hostkey_prompt(HOSTKEY_ACCEPT_REMEMBER)
            else:
                # No key in the input: the password is the operator's to type.
                self.human_step(
                    "Type the Raspberry Pi's password into the test window's password prompt, "
                    "click Connect, and accept its host key if asked.",
                    "the Pi tab shows a shell",
                )
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id, timeout=120.0)
            self.driver.terminal_input("uname -a; echo PR_PI''_DONE", tab_id=tab_id)
            text = self.wait(
                lambda: (lambda t: t if "PR_PI_DONE" in t.replace("PR_PI''_DONE", "") else None)(
                    self.driver.read_terminal(tab_id)
                ),
                timeout=60.0, what="uname output",
            )
            uname = next((ln for ln in text.splitlines() if ln.startswith(("Linux", "Darwin"))), "")
            self.evidence(f"uname: {uname or self.terminal_tail(tab_id)}")
            assert uname, "no uname line from the Pi"
        self.close_all_tabs()

    # ── tab labels + sidebar follow (#5642, #5667) ───────────────────────────
    def _tab_label(self, tab_id: str) -> str:
        """The title the tab strip renders for ``tab_id`` (its tooltip carries it in full)."""
        return self.driver.get_attribute(f"tab-{tab_id}", "title") or ""

    def _sidebar_selected(self, connection_id: str) -> bool:
        return self.driver.get_attribute(f"connection-item-{connection_id}", "aria-selected") == "true"

    def test_09_duplicate_tabs_and_sidebar_follow(self):
        first = unique_name("pr-ssh-dup")
        other = unique_name("pr-ssh-other")
        with self.step(
            "ssh.tabs.duplicate-labels",
            "Two sessions of one connection carry distinguishable tab labels",
            expect="two tabs of the same connection, the second labelled with a '(2)' counter",
        ):
            native = self.need_native()
            t = native.target
            self.switch_to_connections_sidebar()
            for name in (first, other):
                self.create_ssh_connection(
                    name, host=SSH_HOST, port=t.port, username=t.username,
                    auth_method="key", key_path=str(native.client_key), connect=True,
                )
                self.accept_all_hostkeys(timeout=5.0)
                self.wait_connected(self.tab_id_of(name))
            self.connect_connection(first)
            dup_tabs = self.wait(
                lambda: (lambda ts: ts if len(ts) >= 2 else None)(
                    [tab["id"] for tab in self._all_tabs() if tab.get("title") == first]
                ),
                what=f"a second {first!r} tab",
            )
            self.wait_connected(dup_tabs[-1])
            labels = [self._tab_label(tab_id) for tab_id in dup_tabs]
            self.evidence(f"tab labels of {first!r}: {labels}")
            assert len(set(labels)) == len(labels), f"duplicate tabs share a label: {labels}"
            assert any(label.endswith("(2)") for label in labels), labels
        with self.step(
            "ssh.sidebar.follows-tab",
            "Switching tabs moves the sidebar selection to the active tab's connection",
            expect="the sidebar row of the active tab's connection highlighted, no other row",
        ):
            self.require("ssh.tabs.duplicate-labels")
            other_tab = self.tab_id_of(other)
            for tab_id in (other_tab, dup_tabs[0]):
                self.switch_to_tab(tab_id)
                active = self.wait(
                    lambda: (lambda a: a if a and a.get("id") == tab_id else None)(self.active_tab()),
                    what="the tab to become active",
                )
                connection_id = active.get("connectionId")
                self.evidence(f"active tab {active.get('title')!r} -> connection {connection_id!r}")
                assert connection_id, "the SSH tab carries no saved-connection id"
                self.wait(
                    lambda: self._sidebar_selected(connection_id),
                    timeout=10.0, what="the active tab's sidebar row to be selected",
                )
            self.shot(label=None)
        self.close_all_tabs()

    # ── host-key layout ──────────────────────────────────────────────────────
    def test_10b_hostkey_layout(self):
        with self.step(
            "ssh.hostkey.layout",
            "Host-key screens: fingerprints never break mid-string and keep a gap before"
            " their copy button; the rejected-key screen says it once (#5662)",
            expect="no new screen: graded on the ssh.hostkey.prompt / changed captures",
            screenshot=False,
        ):
            self.require("ssh.hostkey.prompt", "ssh.hostkey.changed")
            measured = type(self)._hostkey_layout
            for screen in ("first-contact prompt", "changed-key prompt", "rejected-key screen"):
                self.evidence(f"{screen}: {measured.get(screen, 'not measured')}")
            missing = [
                screen
                for screen in ("first-contact prompt", "changed-key prompt", "rejected-key screen")
                if screen not in measured
            ]
            assert not missing, f"not measured: {missing}"
            problems = [f"{screen}: {p}" for screen, ps in measured.items() for p in ps]
            assert not problems, problems

    # ── host-key emphasis ────────────────────────────────────────────────────
    def test_10c_hostkey_emphasis(self):
        with self.step(
            "ssh.hostkey.emphasis",
            "Changed host key: both accepts are danger-styled and Reject is the default"
            " (Enter rejects); first contact keeps Accept for host primary and Reject a"
            " normal secondary button (#5751, #5826)",
            expect="no new screen: graded on the ssh.hostkey.prompt / changed captures",
            screenshot=False,
        ):
            self.require("ssh.hostkey.prompt", "ssh.hostkey.changed")
            measured = type(self)._hostkey_emphasis
            screens = ("first-contact prompt", "changed-key prompt", "Enter on the changed-key prompt")
            for screen in screens:
                self.evidence(f"{screen}: {measured.get(screen, 'not measured')}")
            missing = [screen for screen in screens if screen not in measured]
            assert not missing, f"not measured: {missing}"
            problems = [f"{screen}: {p}" for screen, ps in measured.items() for p in ps]
            assert not problems, problems

    def test_10d_hostkey_changed_safe(self):
        with self.step(
            "ssh.hostkey.changed-safe",
            "Changed host key: Reject is the right-most primary, both accepts grouped at the"
            " left, Accept once link-style (#5826)",
            expect="no new screen: graded on the ssh.hostkey.changed capture",
            screenshot=False,
        ):
            self.require("ssh.hostkey.changed")
            measured = type(self)._hostkey_safe
            screen = "changed-key prompt"
            self.evidence(f"{screen}: {measured.get(screen, 'not measured')}")
            assert screen in measured, f"not measured: {screen}"
            assert not measured[screen], measured[screen]

    def test_10e_hostkey_compare(self):
        with self.step(
            "ssh.hostkey.compare",
            "Host-key prompts name the connection; a changed key shows grouped fingerprints with"
            " different glyphs, says what changed and offers \"Copy new fingerprint\" (#5862)",
            expect="no new screen: graded on the ssh.hostkey.prompt / changed captures",
            screenshot=False,
        ):
            self.require("ssh.hostkey.prompt", "ssh.hostkey.changed")
            measured = type(self)._hostkey_compare
            screens = ("first-contact prompt", "changed-key prompt")
            for screen in screens:
                self.evidence(f"{screen}: {measured.get(screen, 'not measured')}")
            missing = [screen for screen in screens if screen not in measured]
            assert not missing, f"not measured: {missing}"
            problems = [f"{screen}: {p}" for screen, ps in measured.items() for p in ps]
            assert not problems, problems

    # ── editor layout ────────────────────────────────────────────────────────
    def test_11_editor_layout(self):
        with self.step(
            "ssh.editor-layout",
            "SSH editor: hints under their own fields, ${VAR} note in the section header, "
            "form width capped (#5641), Save and connect primary for a new connection (#5755)",
            expect=(
                "the SSH editor: a capped-width form, the ${VAR} note under the Connection "
                "title above its divider, each hint directly under its field, a narrow Port input"
            ),
        ):
            self.switch_to_connections_sidebar()
            self.open_new_connection_editor()
            self.select_connection_type("ssh")
            self.wait(lambda: self.driver.exists("field-host"), what="the SSH fields")
            rects = measure_editor_layout(self.driver)
            self.evidence(f"form {rects['form']['width']:.0f}px wide, port {rects['port_input']['width']:.0f}px")
            problems = editor_layout_problems(rects)
            # #5755: a new connection's primary is Save and connect, right-most.
            footer = measure_editor_footer(self.driver)
            self.evidence(f"footer {[(b['testId'], b['primary']) for b in footer]}")
            problems += editor_primary_problems(footer, editing=False)
            # #5835: Type first, no hint that repeats its label, the ~/.ssh/config
            # link on Host's label row, Test left of Cancel on one footer row.
            layout = measure_connection_editor(self.driver)
            self.evidence(f"hints {[(h['key'], h['hint']) for h in layout['hints']]}")
            problems += connection_editor_layout_problems(layout)
            assert not problems, problems
        try:
            if self.driver.exists("connection-editor-cancel"):
                self.driver.click("connection-editor-cancel")
            self.dismiss_modals()
        except Exception as exc:  # noqa: BLE001 - cleanup must not fail the run
            print(f"[product-run] could not close the editor cleanly: {exc}")

    # ── SSH chip: host-key trust (#5669) ─────────────────────────────────────
    def test_12_ssh_chip_trust(self):
        name = unique_name("pr-ssh-chip-trust")
        with self.step(
            "ssh.chip.trust",
            "The SSH chip's tooltip says how the session's host key is trusted (#5669)",
            expect="an SSH tab whose status-bar SSH chip tooltip reads 'Host key: trusted (SHA256:…)'",
        ):
            self.require("ssh.key.login")
            native = self.need_native()
            port = native.target.port
            want = host_key_fingerprint(native.host_pubkey) if native.host_pubkey else None
            # ssh.key.login remembered the target's key: this connect trusts it silently.
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), connect=True,
            )
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            self.switch_to_tab(tab_id)
            title = self.wait(
                lambda: (lambda t: t if "Host key:" in t else None)(
                    self.driver.get_attribute("status-bar-ssh", "data-tooltip") or ""
                ),
                timeout=10.0, what="the host-key line in the SSH chip tooltip",
            )
            self.evidence(f"SSH chip tooltip: {title!r}; server fingerprint {want!r}")
            assert want and f"Host key: trusted ({want})" in title, title
        self.close_all_tabs()

    # ── collapsed folder hiding the active tab's connection (#5706) ─────────
    def _folder_expanded(self, folder_id: str) -> bool:
        return self.driver.get_attribute(folder_toggle_testid(folder_id), "aria-expanded") == "true"

    def test_13_sidebar_collapsed_folder_marks_active(self):
        folder_name = unique_name("pr-follow-folder")
        inside = unique_name("pr-follow-inside")
        outside = unique_name("pr-follow-outside")
        with self.step(
            "ssh.sidebar.collapsed-folder-marker",
            "A collapsed folder holding the active tab's connection is marked, not expanded",
            expect="the collapsed folder row with a small accent dot; the folder stays collapsed",
        ):
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            folder = self.create_folder(folder_name)
            folder_row = folder_toggle_testid(folder["id"])
            self.folder_context_action(folder["id"], "context-folder-new-connection")
            self.wait(self.editor_open, what="the new-connection editor")
            self.driver.type(self.EDITOR_NAME, inside)
            self._click_editor_save(True)
            inside_tab = self.tab_id_of(inside)
            self.create_local_connection(outside, connect=True)
            self.tab_id_of(outside)
            self.wait(lambda: self.driver.exists(folder_row), what="the folder row")
            if self._folder_expanded(folder["id"]):
                self.driver.click(folder_row)
            self.wait(
                lambda: not self._folder_expanded(folder["id"]), what="the folder to collapse"
            )
            self.switch_to_tab(inside_tab)
            active = self.wait(
                lambda: (lambda a: a if a and a.get("id") == inside_tab else None)(
                    self.active_tab()
                ),
                what="the in-folder tab to become active",
            )
            connection_id = active.get("connectionId")
            assert connection_id, "the in-folder tab carries no saved-connection id"
            marker = f"{folder_row}-active-marker"
            self.wait(lambda: self.driver.exists(marker), what="the contains-active marker")
            label = self.driver.get_attribute(marker, "aria-label")
            self.evidence(f"folder {folder_name!r}: marker label {label!r}")
            assert label == "Contains the active connection", label
            assert not self._folder_expanded(folder["id"]), "a tab switch expanded the folder"
            assert not self.driver.exists(connection_item_testid(connection_id))
            self.shot(label=None)
        with self.step(
            "ssh.sidebar.collapsed-folder-expand",
            "Expanding the marked folder shows the active connection's row selected",
            expect="the folder expanded with the active tab's connection row highlighted",
        ):
            self.require("ssh.sidebar.collapsed-folder-marker")
            self.driver.click(folder_row)
            row = connection_item_testid(connection_id)
            self.wait(
                lambda: self.driver.get_attribute(row, "aria-selected") == "true",
                timeout=10.0, what="the active connection row to show selected",
            )
            assert not self.driver.exists(marker), "the marker stayed on the expanded folder"
            self.shot(label=None)
        self.close_all_tabs()
