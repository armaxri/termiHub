"""A telnet connection through a jump host, in the real app (#9190).

#9147 lets a telnet connection reach its server through the shared **Jump
host** section (``proxyJump``): termiHub opens an SSH local forward on the last
hop and dials the telnet server through it. The backend is proven headlessly by
``crates/core/tests/telnet_jump_host.rs`` and the editor by vitest; this module
drives it through the UI:

* TELNET-JUMP-01: a telnet connection with one inline hop, filled by
  :meth:`JumpHostUi.fill_jump_host`;
* TELNET-JUMP-02: the hop is a saved SSH connection, picked in the hop's
  "Saved connection" source (resolved by ``resolve_jump_host_refs``).

Each class gets a fresh app, so both meet the bastion's host-key prompt. The
telnet target asks no host key, so the bastion's is the only prompt. A rerun
shares the class's app, which already trusts the bastion, so a rerun accepts
the prompt if it comes but does not require it (#9623). Then the tab shows the
telnet server's banner (the in-test server only: the Docker ``telnet-server``
prints none, #9623) and its ``login:`` prompt, the test logs in and an echoed
line comes back through the chain.

Lanes (:func:`telnet_jump_target`):

* macOS (native sshd fixture, ``--jump-host``): the bastion is the fixture's
  second sshd on this computer, so it reaches the in-test
  :class:`~termihub_harness.product_run.telnet_server.TelnetServer` on loopback.
  No Docker.
* Linux: the ``ssh-jumphost-bastion`` container reaches the ``telnet-server``
  container by its compose service name on the shared ``test-net``.
* Windows: skipped, the in-test telnet server runs its shell on a POSIX pty
  (``skip-allowlist.d/9190-telnet-jump-host-posix-pty.json``).
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from typing import Optional

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    NATIVE_SSH_TARGET,
    SSH_BASTION_PORT,
    SSH_HOST,
    SSH_KEY_PATH,
    SSH_USERNAME,
    ConnectionsUi,
    JumpHostUi,
    PasswordPromptUi,
    SystemTest,
    TabsUi,
    TELNET_SERVICE,
    TerminalUi,
    unique_name,
)
from termihub_harness.product_run.telnet_server import (
    BANNER as IN_TEST_BANNER,
    TelnetServer,
    TelnetUnavailable,
)

pytestmark = pytest.mark.integration

#: The account on the in-test telnet server (a test constant, never a secret).
IN_TEST_USER = "telnet-jump"
IN_TEST_PASSWORD = "telnet-jump-pw"
#: The Docker ``telnet-server`` container (``tests/docker/telnet-server``): its
#: in-network port and account. Its inetutils ``telnetd -h`` shows no banner
#: (``/etc/issue.net`` never reaches the terminal), only ``login:`` (#9623).
CONTAINER_PORT = 23
CONTAINER_USER = "testuser"
CONTAINER_PASSWORD = "testpass"
#: Why the suite skips on Windows (``skip-allowlist.d`` matches it exactly).
WINDOWS_REASON = "the telnet jump-host test's in-test telnet server needs a POSIX pty"

#: Budget for the chain (SSH to the bastion, forward, telnet) to come up.
CONNECT_TIMEOUT = 90.0
#: Budget for the bastion's host-key prompt to open.
HOST_KEY_PROMPT_TIMEOUT = 45.0


@dataclass(frozen=True)
class TelnetJumpTarget:
    """A telnet server as the jump host reaches it."""

    host: str
    port: int
    username: str
    password: str
    #: The text the server prints before ``login:``; ``None`` when it prints none.
    banner: Optional[str]
    #: The in-test server, when the target is one (its logins are readable).
    server: Optional[TelnetServer]


@pytest.fixture(scope="class")
def telnet_jump_target(request, tmp_path_factory):
    """A telnet server the ``ssh_bastion_fixtures`` bastion can reach.

    On the native sshd lane the bastion is this computer, so the target is an
    in-test loopback server with a scratch ``HOME`` and no history file. On the
    Linux lane the bastion is a container on ``test-net``, so the target is the
    Docker ``telnet-server`` by its service name.
    """
    if NATIVE_SSH_TARGET is not None:
        try:
            srv = TelnetServer(
                tmp_path_factory.mktemp("telnet-jump-home"),
                username=IN_TEST_USER,
                password=IN_TEST_PASSWORD,
            )
            srv.start()
        except TelnetUnavailable as exc:
            pytest.fail(f"the in-test telnet server did not start: {exc}")
        request.cls.target = TelnetJumpTarget(
            "127.0.0.1", srv.port, IN_TEST_USER, IN_TEST_PASSWORD, IN_TEST_BANNER, srv
        )
        yield request.cls.target
        srv.stop()
        return
    request.getfixturevalue("telnet_fixtures")
    request.cls.target = TelnetJumpTarget(
        TELNET_SERVICE,
        CONTAINER_PORT,
        CONTAINER_USER,
        CONTAINER_PASSWORD,
        None,
        None,
    )
    yield request.cls.target


class _TelnetJumpBase(JumpHostUi, PasswordPromptUi, TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """Connect a telnet tab through the bastion and round-trip a line."""

    # Live connects go through a chain; give bridge commands the live budget.
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    target: TelnetJumpTarget
    #: Set on the concrete class once its app has seen the bastion's host-key
    #: prompt and accepted it with "Accept for host" (persisted trust).
    bastion_trusted: bool = False

    @pytest.fixture(autouse=True)
    def _cleanup(self):
        yield
        self.close_all_tabs()

    def _require_key(self) -> None:
        if not SSH_KEY_PATH.exists():
            pytest.skip(f"SSH key fixture missing: {SSH_KEY_PATH}")

    def _accept_bastion_host_key(self, name: str) -> str:
        """Wait for the bastion's host-key prompt, check its host, accept it.

        A fresh app trusts no host yet, so the prompt must appear: a connect
        that skipped it would not have verified the bastion at all. A rerun
        attempt shares the class's app, which remembered the bastion on the
        first attempt, so there the prompt is optional (#9623): it is checked
        and accepted if it comes, and the connect proceeds if it does not.
        """
        cls = type(self)
        if cls.bastion_trusted:
            prompted = self._wait_for_host_key_prompt_or_tab(name)
            if not prompted:
                return ""
        else:
            self.wait(
                self._host_key_prompt_open,
                timeout=HOST_KEY_PROMPT_TIMEOUT,
                what="the bastion's host-key prompt",
            )
        host = self.driver.get_text("ssh-hostkey-host")
        assert str(SSH_BASTION_PORT) in host, f"the host-key prompt is not the bastion's: {host!r}"
        # "Accept for host" persists the trust in this class's app, so from
        # here on a rerun may legitimately see no prompt.
        cls.bastion_trusted = True
        assert self.accept_host_key_prompt(), "the bastion's host-key prompt was not accepted"
        return host

    def _wait_for_host_key_prompt_or_tab(self, name: str) -> bool:
        """On a rerun: wait until the prompt opens (``True``) or tab ``name``
        connects without one (``False``), the bastion being trusted already."""

        def settled() -> Optional[str]:
            if self._host_key_prompt_open():
                return "prompt"
            tab = self.find_tab(name)
            if tab and self.terminal_session_status(tab["id"]) == "connected":
                return "connected"
            return None

        outcome = self.wait(
            settled,
            timeout=CONNECT_TIMEOUT,
            what="the bastion's host-key prompt or the telnet tab to connect (bastion trusted)",
        )
        return outcome == "prompt"

    def _wait_tail(self, tab_id: str, suffix: str, what: str) -> None:
        self.wait(
            lambda: self.driver.read_terminal(tab_id).rstrip().endswith(suffix),
            timeout=CONNECT_TIMEOUT,
            what=what,
        )

    def _banner_login_and_echo(self, tab_id: str, marker: str) -> None:
        """See the banner (if the server has one), log in and prove an echoed
        line comes back."""
        target = self.target
        if target.banner is not None:
            self.wait_for_output(target.banner, tab_id=tab_id, timeout=CONNECT_TIMEOUT)
        self._wait_tail(tab_id, "login:", "the telnet login prompt through the jump host")
        self.driver.terminal_input(f"{target.username}\r", tab_id=tab_id)
        self._wait_tail(tab_id, "Password:", "the telnet password prompt")
        self.driver.terminal_input(f"{target.password}\r", tab_id=tab_id)
        if target.server is not None:
            self.wait(
                lambda: target.server.latest().logged_in,
                what="the in-test telnet server to accept the login",
            )
        # Both shells' prompts end in "$" (the in-test "telnet-pr$ ", bash's "~$ ").
        self._wait_tail(tab_id, "$", "the telnet shell prompt")
        # Split the marker in the typed command so only the echoed output (not
        # the command line itself) can satisfy the wait.
        head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
        self.driver.terminal_input(f"echo {head}''{tail}\r", tab_id=tab_id)
        self.wait_for_output(marker, tab_id=tab_id, timeout=CONNECT_TIMEOUT)

    def _connect(self, name: str, fill_route) -> str:
        """Create + Save and connect a telnet connection routed by ``fill_route``."""
        target = self.target
        sessions_before = len(target.server.sessions) if target.server else 0
        self.create_telnet_connection(
            name, host=target.host, port=target.port, connect=True, before_save=fill_route
        )
        self._accept_bastion_host_key(name)
        tab_id = self.wait(lambda: self.find_tab(name), what=f"the {name!r} tab")["id"]
        self.wait(
            lambda: self.terminal_session_status(tab_id) == "connected",
            timeout=CONNECT_TIMEOUT,
            what="the telnet tab to connect through the jump host",
        )
        if target.server is not None:
            self.wait(
                lambda: len(target.server.sessions) > sessions_before,
                what="the in-test telnet server to see a session through the bastion",
            )
        return tab_id


@pytest.mark.skipif(sys.platform.startswith("win"), reason=WINDOWS_REASON)
@pytest.mark.usefixtures("ssh_bastion_fixtures", "telnet_jump_target")
@pytest.mark.native_sshd
class TestTelnetThroughInlineJumpHost(_TelnetJumpBase):
    """TELNET-JUMP-01: an inline hop in the shared Jump host section."""

    def test_banner_and_echo_through_an_inline_hop(self):
        self._require_key()
        self.close_all_tabs()
        tab_id = self._connect(
            unique_name("telnet-jump-inline"),
            lambda: self.fill_jump_host(
                host=SSH_HOST,
                port=SSH_BASTION_PORT,
                username=SSH_USERNAME,
                key_path=SSH_KEY_PATH,
            ),
        )
        self._banner_login_and_echo(tab_id, "TH_TELNET_JUMP_INLINE_9190")


@pytest.mark.skipif(sys.platform.startswith("win"), reason=WINDOWS_REASON)
@pytest.mark.usefixtures("ssh_bastion_fixtures", "telnet_jump_target")
@pytest.mark.native_sshd
class TestTelnetThroughSavedJumpHost(_TelnetJumpBase):
    """TELNET-JUMP-02: a saved SSH connection as the hop."""

    def _pick_saved_hop(self, hop_id: str) -> None:
        self.wait(
            lambda: self.driver.exists(self.JUMP_HOST_ENABLED), what="the Jump host section"
        )
        self.driver.click(self.JUMP_HOST_ENABLED)
        self.wait(
            lambda: self.driver.exists("jump-host-source-saved-0"),
            what="the jump-host hop editor",
        )
        self.driver.click("jump-host-source-saved-0")
        self.wait(
            lambda: self._try_select("jump-host-connection-0", hop_id),
            what="the saved SSH connection to be selectable as the hop",
        )

    def test_banner_and_echo_through_a_saved_ssh_hop(self):
        self._require_key()
        self.close_all_tabs()
        hop = unique_name("telnet-jump-bastion")
        self.create_ssh_connection(
            hop,
            host=SSH_HOST,
            port=SSH_BASTION_PORT,
            username=SSH_USERNAME,
            auth_method="key",
            key_path=str(SSH_KEY_PATH),
            connect=False,
        )
        hop_id = self.require_connection(hop)["id"]
        tab_id = self._connect(
            unique_name("telnet-jump-saved"), lambda: self._pick_saved_hop(hop_id)
        )
        self._banner_login_and_echo(tab_id, "TH_TELNET_JUMP_SAVED_9190")
