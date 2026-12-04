"""Unit tests for EmbeddedServicesUi's stop against the stop confirmation (#6424).

Machinery group (no app): drives :class:`~termihub_harness.ui.EmbeddedServicesUi`
against a fake driver. A stop asks first while someone is connected (#6068), as
a TFTP server reports right after a download. The teardown's stop never answered
that dialog, so it stayed open over the Services sidebar and every later test in
the worker failed on its overlay (nightly 47353353809, macOS).
"""

from __future__ import annotations

import time

import pytest

from termihub_harness.ui import EmbeddedServicesUi
from termihub_harness.ui.base import COMMON_MODAL_MARKERS

SERVER = "srv-1"


class FakeServices:
    """A driver double: one running server whose Stop may ask first.

    Literal testids on purpose: the double describes the app's DOM
    (``ServicesSidebar`` renders the ``confirm-service-lifecycle`` ConfirmDialog).
    """

    DIALOG = "confirm-service-lifecycle-dialog"
    CONFIRM = "confirm-service-lifecycle-confirm"

    def __init__(self, *, connected: bool):
        self.connected = connected
        self.status = "running"
        self.dialog_open = False

    def get_state(self, path=None, timeout=None):
        assert path == "embeddedServerStates"
        return {SERVER: {"status": self.status}}

    def exists(self, test_id):
        if test_id in (self.DIALOG, self.CONFIRM):
            return self.dialog_open
        return test_id.startswith("ctx-edit-")

    def context_menu(self, test_id):
        pass

    def click(self, test_id):
        if self.dialog_open and test_id != self.CONFIRM:
            raise AssertionError(f"{test_id} is covered by the stop confirmation")
        if test_id in (f"server-stop-{SERVER}", f"ctx-stop-{SERVER}"):
            if self.connected:
                self.dialog_open = True
            else:
                self.status = "stopped"
        elif test_id == self.CONFIRM:
            self.dialog_open = False
            self.status = "stopped"


class _Services(EmbeddedServicesUi):
    """EmbeddedServicesUi bound to a fake driver (SystemTest supplies the real one)."""

    def __init__(self, driver):
        self.driver = driver

    def wait(self, predicate, *, timeout=2.0, interval=0.01, what="condition"):
        deadline = time.monotonic() + timeout
        while True:
            result = predicate()
            if result:
                return result
            if time.monotonic() >= deadline:
                raise TimeoutError(f"timed out waiting for {what}")
            time.sleep(interval)


@pytest.mark.parametrize("via", ["row", "context menu"])
def test_stop_answers_the_confirmation_while_someone_is_connected(via):
    driver = FakeServices(connected=True)
    services = _Services(driver)

    if via == "row":
        services.stop_server(SERVER)
    else:
        services.ctx_stop_server(SERVER)

    assert driver.status == "stopped"
    assert not driver.dialog_open, "the stop confirmation was left open"


@pytest.mark.parametrize("via", ["row", "context menu"])
def test_stop_without_a_confirmation_still_stops(via):
    driver = FakeServices(connected=False)
    services = _Services(driver)

    if via == "row":
        services.stop_server(SERVER)
    else:
        services.ctx_stop_server(SERVER)

    assert driver.status == "stopped"


def test_a_rerun_reset_knows_the_stop_confirmation():
    """A failed attempt that left the confirmation open is closed before the rerun."""
    assert FakeServices.DIALOG in COMMON_MODAL_MARKERS
