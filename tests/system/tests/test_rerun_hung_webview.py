"""Recovery when an earlier test left the suite app's webview hung (#8104).

In nightly 50178119237 the Windows WebView2 renderer stopped answering right
after a Save & connect. Its bridge socket stayed open, so the dead-driver
recovery (#4861) did not fire, and every later test of the class and every
rerun waited out the 60 s command timeout on the same frozen page: 11 errors
and about two hours of the lane. Before each test the harness now probes a
page that timed out a command since the last check, and relaunches the app
when the probe times out too. These checks use fakes, so no app launches.
"""

from __future__ import annotations

import asyncio
import threading

import pytest

from termihub_harness import SystemTest, deadlines
from termihub_harness.bridge import HEALTH_PROBE_TEST_ID, BridgeError, Driver

TIMED_OUT = "command timed out after 60.0s"


class _Driver:
    """Driver double: a timeout count and a ping that answers or times out."""

    def __init__(self, *, timeouts=0, ping_error=None, connected=True):
        self.is_connected = connected
        self._timeouts = timeouts
        self._ping_error = ping_error
        self.pings: list[float] = []

    def take_timeouts(self):
        count, self._timeouts = self._timeouts, 0
        return count

    def ping(self, *, timeout):
        self.pings.append(timeout)
        if self._ping_error is not None:
            raise BridgeError("exists", self._ping_error)


def _suite(driver):
    restarts: list[int] = []

    class Suite(SystemTest):
        pass

    Suite.driver = driver

    def restart_app(self, between=None, *, args=()):
        restarts.append(1)
        type(self).driver = _Driver()

    Suite.restart_app = restart_app
    return Suite, restarts


def test_no_timeout_means_no_probe():
    driver = _Driver(ping_error=TIMED_OUT)
    suite, restarts = _suite(driver)
    suite().recover_hung_webview("t::a")
    assert driver.pings == []
    assert restarts == []


def test_a_slow_page_that_answers_is_left_alone():
    driver = _Driver(timeouts=2)
    suite, restarts = _suite(driver)
    suite().recover_hung_webview("t::a")
    assert driver.pings == [deadlines.HUNG_WEBVIEW_PROBE]
    assert restarts == []
    assert suite.driver is driver
    # The count was taken: the next test does not probe again.
    suite().recover_hung_webview("t::b")
    assert driver.pings == [deadlines.HUNG_WEBVIEW_PROBE]


def test_a_hung_page_relaunches_the_app(capsys):
    hung = _Driver(timeouts=1, ping_error=TIMED_OUT)
    suite, restarts = _suite(hung)
    suite().recover_hung_webview("tests/test_x.py::TestX::test_next")
    assert restarts == [1]
    assert suite.driver is not hung
    out = capsys.readouterr().out
    assert "[hung-webview] tests/test_x.py::TestX::test_next" in out
    assert "relaunching the app" in out


def test_a_closed_socket_is_left_to_the_dead_driver_recovery():
    # A ping that fails for another reason than a timeout is not a hang.
    driver = _Driver(timeouts=1, ping_error="bridge connection closed")
    suite, restarts = _suite(driver)
    suite().recover_hung_webview("t::a")
    assert restarts == []


def test_a_disconnected_driver_is_not_probed():
    driver = _Driver(timeouts=1, ping_error=TIMED_OUT, connected=False)
    suite, restarts = _suite(driver)
    suite().recover_hung_webview("t::a")
    assert driver.pings == []
    assert restarts == []


def test_a_suite_without_a_driver_is_skipped():
    suite, restarts = _suite(None)
    suite().recover_hung_webview("t::a")
    assert restarts == []


# ── The real Driver counts its timeouts ──────────────────────────────────────


class _Connection:
    """Connection double: every command times out, or every one answers."""

    def __init__(self, *, time_out):
        self._closed = False
        self.window = "main"
        self._time_out = time_out
        self.commands: list[dict] = []

    async def send(self, command, timeout):
        self.commands.append(command)
        if self._time_out:
            raise BridgeError(command.get("action", ""), f"command timed out after {timeout}s")
        return {"ok": True, "value": False}


@pytest.fixture
def loop():
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    yield loop
    loop.call_soon_threadsafe(loop.stop)
    thread.join(timeout=5)
    loop.close()


def test_driver_counts_timed_out_commands(loop):
    driver = Driver(_Connection(time_out=True), loop)
    for _ in range(2):
        with pytest.raises(BridgeError, match="timed out"):
            driver.exists("x")
    assert driver.take_timeouts() == 2
    assert driver.take_timeouts() == 0


def test_driver_ping_asks_for_the_probe_test_id(loop):
    connection = _Connection(time_out=False)
    driver = Driver(connection, loop)
    driver.ping(timeout=1.0)
    assert connection.commands == [{"action": "exists", "testId": HEALTH_PROBE_TEST_ID}]
    assert driver.take_timeouts() == 0
