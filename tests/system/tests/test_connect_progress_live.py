"""Live grade of the connecting screen: ring, Abort and Retry (#6268).

PR #5088 (#5081) made every connect attempt end in a final state and start a
fresh ring. ``ConnectProgress.test.tsx``, ``appStore.connectAttemptSettle.test.ts``
and ``tests/visual/connectRetry.spec.ts`` prove it against a mocked backend; this
suite drives the built app with the real backend against a host that never
answers, so the #5093 hand re-check is no longer needed.

The hosts are loopback endpoints the test creates itself
(:mod:`termihub_harness.blackhole`), not a routable dead address like
``10.255.255.1``, whose behaviour depends on the runner's network:

* **SSH** connects to a :class:`SilentListener`: TCP succeeds and the app then
  waits for a banner that never comes. It runs on every OS, and the listener
  sees each attempt's socket open and close.
* **Telnet** is connected once TCP is, so it needs the TCP handshake itself to
  hang: a :class:`SynBlackhole`. Where the OS has no unprivileged way to drop a
  SYN (the probe on start says so), the telnet grade skips with an allowlisted
  reason; SSH grades the same screen there.

Each grade: the ring fills while connecting; **Abort** ends the attempt in
"Connection aborted", the ring is gone and stays gone past the backend's own
timeout, and the backend lets go of the socket; **Retry** starts a fresh ring
that fills again and, with a short configured connect timeout, ends in "Timed
out" with the timeout hint.
"""

from __future__ import annotations

import time
from typing import Callable, Optional

import pytest

from termihub_harness import ConnectionsUi, SystemTest, TabsUi, TerminalUi, unique_name
from termihub_harness.blackhole import BlackholeUnavailable, SilentListener, SynBlackhole

pytestmark = pytest.mark.integration

#: The connection's "Connect timeout (s)": long enough to sample the ring and
#: click Abort inside it, short enough that the timed-out retry ends in seconds.
CONNECT_TIMEOUT_S = 12
#: The overlay's ``ConnectProgress`` root; its ``data-phase`` is the screen's state.
PROGRESS = "terminal-connection-progress"
#: The progress ring (only while connecting); ``--cp-progress`` is its fill, 0..1.
RING = "connect-progress-ring"
ABORT_BTN = "terminal-connection-abort-btn"
RETRY_BTN = "terminal-connection-retry-btn"
#: Fill the first attempt must reach before Abort (~4.5 s of the 90 s client
#: deadline the ring tracks), so a fresh ring is clearly below it.
FILLED_BEFORE_ABORT = 0.05
#: Most a just-restarted ring may show (~2.7 s): a reused ring would be above
#: :data:`FILLED_BEFORE_ABORT`.
FRESH_RING_MAX = 0.03
#: The connecting screen's headline follows its stepper (#9423): "Connecting to
#: host…" up to Connect, "Signing in to host…" on Host key and Authenticate.
#: The silent SSH host takes the TCP connect, so its stepper is on Host key by
#: the time the screen is read; the SYN-blackholed telnet host stays on Connect.
CONNECTING_HEADLINES = ("Connecting to", "Signing in to")
#: Skip reason when the OS answers every SYN (allowlisted per lane).
NO_SYN_BLACKHOLE = (
    "this OS completes or refuses a loopback TCP connect that should stay pending, "
    "so the telnet connect cannot be held open without privileges"
)


class _ConnectingScreenGrade(TerminalUi, TabsUi, ConnectionsUi, SystemTest):
    """The shared Abort → Retry → timeout grade; subclasses open the connection."""

    #: Which connection type's overlay this grades (for messages).
    kind = ""

    def open_connection(self, name: str) -> None:
        raise NotImplementedError

    # Endpoint hooks: the SSH listener can count sockets, the SYN blackhole cannot.
    def attempts_seen(self) -> Optional[int]:
        return None

    def sockets_open(self) -> Optional[int]:
        return None

    # ── reads ────────────────────────────────────────────────────────────────
    def phase(self) -> Optional[str]:
        return self.driver.get_attribute(PROGRESS, "data-phase")

    def progress(self) -> float:
        """The ring's fill; a ``BridgeError`` (no ring) is retried by ``wait``."""
        return float(self.driver.get_computed_style("--cp-progress", RING))

    def wait_phase(self, want: str, *, timeout: float, what: str) -> None:
        self.wait(lambda: self.phase() == want, timeout=timeout, what=what)

    def wait_progress(self, ok: Callable[[float], bool], *, timeout: float, what: str) -> float:
        box: list[float] = []

        def sample() -> bool:
            value = self.progress()
            box[:] = [value]
            return ok(value)

        self.wait(sample, timeout=timeout, interval=0.25, what=what)
        return box[0]

    def overlay_text(self) -> str:
        return self.driver.get_text(PROGRESS)

    # ── the grade ────────────────────────────────────────────────────────────
    def run_grade(self) -> None:
        # Inactive tabs keep their overlay mounted and the testids carry no tab
        # id: start from an empty tab strip (see test_telnet.py).
        self.close_all_tabs()
        name = unique_name(f"connect-grade-{self.kind}")
        self.open_connection(name)
        tab_id = self.wait(lambda: self.find_tab(name), what=f"the {self.kind} tab")["id"]

        # 1. Connecting: the ring is there and fills.
        self.wait_phase("connecting", timeout=15, what=f"the {self.kind} connecting screen")
        # The cancelled connect's own timeout runs from about here (the
        # attempt started a moment before the screen showed).
        started = time.monotonic()
        headline = self.overlay_text()
        assert any(h in headline for h in CONNECTING_HEADLINES), (
            f"the {self.kind} connecting screen heads neither "
            f"{' nor '.join(map(repr, CONNECTING_HEADLINES))}: {headline!r}"
        )
        first = self.wait_progress(lambda v: v >= 0.0, timeout=10, what="the progress ring")
        filled = self.wait_progress(
            lambda v: v >= max(FILLED_BEFORE_ABORT, first + 0.01),
            timeout=CONNECT_TIMEOUT_S - 2,
            what="the ring to fill while connecting",
        )
        assert self.phase() == "connecting", (
            f"the {self.kind} attempt ended before Abort could be clicked "
            f"(phase {self.phase()!r}); the host is not a blackhole"
        )
        seen = self.attempts_seen()
        if seen is not None:
            assert seen == 1, (
                f"the host saw {seen} connections for the first attempt, not 1"
                if seen
                else "the first attempt did not reach the host"
            )

        # 2. Abort: a final state, no ring, nothing comes back to life.
        self.driver.click(ABORT_BTN)
        self.wait_phase("aborted", timeout=10, what="Abort to end in 'Connection aborted'")
        assert "Connection aborted" in self.overlay_text()
        assert not self.driver.exists(RING), "the ring is still shown after Abort"
        assert self.driver.exists(RETRY_BTN), "the aborted screen offers no Retry"
        if self.sockets_open() is not None:
            self.wait(
                lambda: self.sockets_open() == 0,
                timeout=10,
                what="Abort to close the app's connection (no leaked backend session)",
            )
        # Hold past the backend's own timeout for this attempt: a late result
        # of the cancelled connect must not revive or re-label the screen.
        hold_until = started + CONNECT_TIMEOUT_S + 3
        while time.monotonic() < hold_until:
            assert self.phase() == "aborted", (
                f"the aborted screen changed to {self.phase()!r} on its own"
            )
            assert not self.driver.exists(RING), "a ring came back after Abort"
            time.sleep(0.5)
        assert self.terminal_session_status(tab_id) not in ("connecting", "connected"), (
            "the aborted attempt is still a live session"
        )

        # 3. Retry: a fresh attempt with a fresh ring that fills again …
        seen_before = self.attempts_seen()
        self.driver.click(RETRY_BTN)
        self.wait_phase("connecting", timeout=15, what="Retry to start a new attempt")
        fresh = self.wait_progress(lambda v: v >= 0.0, timeout=10, what="the retry's ring")
        assert fresh <= FRESH_RING_MAX < filled, (
            f"the retry's ring starts at {fresh:.3f}, not afresh (first attempt reached {filled:.3f})"
        )
        if seen_before is not None:
            self.wait(
                lambda: (self.attempts_seen() or 0) > seen_before,
                timeout=10,
                what="Retry to open a new connection to the host",
            )
        self.wait_progress(
            lambda v: v > fresh + 0.01, timeout=8, what="the retry's ring to fill"
        )

        # 4. … that ends in the timed-out state at the configured timeout.
        self.wait_phase(
            "timeout",
            timeout=CONNECT_TIMEOUT_S + 15,
            what=f"the retry to time out after {CONNECT_TIMEOUT_S}s",
        )
        text = self.overlay_text()
        assert "Timed out" in text, f"the timed-out screen has no heading: {text!r}"
        assert "timed out" in text.replace("Timed out", "", 1).lower(), (
            f"the timed-out screen does not say why: {text!r}"
        )
        assert not self.driver.exists(RING), "the ring is still shown after the timeout"
        assert self.driver.exists(RETRY_BTN), "the timed-out screen offers no Retry"
        if self.sockets_open() is not None:
            self.wait(
                lambda: self.sockets_open() == 0,
                timeout=10,
                what="the timed-out attempt to close its connection",
            )
        assert self.terminal_session_status(tab_id) not in ("connecting", "connected")


# Both endpoints are per test, not per class: a pytest rerun must start from a
# host that has seen no connection yet, or the counts of the failed attempt
# carry over (#6328).
@pytest.fixture
def silent_ssh_host(request):
    """An SSH "server" that accepts and never sends its banner."""
    with SilentListener() as listener:
        request.instance.listener = listener
        yield listener


@pytest.mark.usefixtures("silent_ssh_host")
class TestSshConnectingScreen(_ConnectingScreenGrade):
    """SSH: banner wait on a silent listener (every OS)."""

    kind = "ssh"
    listener: SilentListener

    def open_connection(self, name: str) -> None:
        def set_timeout() -> None:
            self.expand_form_group("advanced")  # "Connect timeout (s)" lives there
            self.driver.type("field-connectTimeoutSecs", str(CONNECT_TIMEOUT_S))

        # Agent auth: nothing to prompt for before the connect, and the banner
        # never arrives, so no agent is ever asked. Auto-reconnect off so the
        # grade sees the manual screens only.
        self.create_ssh_connection(
            name,
            host="127.0.0.1",
            port=self.listener.port,
            username="connect-grade",
            auth_method="agent",
            auto_reconnect=False,
            connect=True,
            before_save=set_timeout,
        )

    def attempts_seen(self) -> Optional[int]:
        return self.listener.accepted

    def sockets_open(self) -> Optional[int]:
        return self.listener.open_connections()

    def test_ring_abort_and_retry_against_a_silent_ssh_host(self):
        self.run_grade()


@pytest.fixture
def syn_blackhole(request):
    """A loopback port whose TCP handshake never completes."""
    try:
        hole = SynBlackhole().start()
    except BlackholeUnavailable as exc:
        print(f"[connect-grade] SynBlackhole unavailable: {exc}")
        pytest.skip(NO_SYN_BLACKHOLE)
    request.instance.hole = hole
    yield hole
    hole.stop()


@pytest.mark.usefixtures("syn_blackhole")
class TestTelnetConnectingScreen(_ConnectingScreenGrade):
    """Telnet: TCP connect to a port whose SYNs are dropped."""

    kind = "telnet"
    hole: SynBlackhole

    def open_connection(self, name: str) -> None:
        self.create_telnet_connection(
            name,
            host="127.0.0.1",
            port=self.hole.port,
            connect=True,
            connect_timeout_secs=CONNECT_TIMEOUT_S,
        )

    def test_ring_abort_and_retry_against_a_blackholed_telnet_host(self):
        self.run_grade()
