"""Machinery test: the setup helpers confirm an unverified local binary (#7672).

Start Setup stays disabled until the user ticks "install this unverified
binary" for a local file. The 2026-12-16 nightly failed every setup the harness
drove, and on Windows the dialog it left open covered every later click. Runs
in the fast ``not integration`` group against a scripted driver (no app).
"""

from __future__ import annotations

from typing import Optional

import pytest

from termihub_harness.ui.agent import AgentUi


class _SetupDriver:
    """A setup form: the confirmation shows once a local path is typed."""

    def __init__(self, *, confirm_shown: bool = True) -> None:
        self.confirm_shown = confirm_shown
        self.path = ""
        self.allowed = False
        self.running = False
        self.dialog_open = True
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        if test_id == AgentUi.SETUP_ALLOW_UNVERIFIED:
            return self.dialog_open and self.confirm_shown and bool(self.path)
        if test_id == AgentUi.SETUP_BINARY_PATH:
            return self.dialog_open
        if test_id == AgentUi.SETUP_CANCEL_RUNNING:
            return self.running
        if test_id == AgentUi.SETUP_CANCEL:
            return self.dialog_open and not self.running
        return False

    def get_attribute(self, test_id: str, attribute: str) -> Optional[str]:
        if test_id == AgentUi.SETUP_ALLOW_UNVERIFIED and attribute == "data-state":
            return "checked" if self.allowed else "unchecked"
        return None

    def type(self, test_id: str, text: str) -> None:
        if test_id == AgentUi.SETUP_BINARY_PATH:
            self.path = text

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == AgentUi.SETUP_ALLOW_UNVERIFIED:
            self.allowed = not self.allowed
        elif test_id == AgentUi.SETUP_SUBMIT:
            if self.confirm_shown and not self.allowed:
                raise AssertionError("agent-setup-submit cannot be clicked: it is disabled")
            self.running = True
        elif test_id == AgentUi.SETUP_CANCEL_RUNNING:
            self.running = False
            self.dialog_open = False
        elif test_id == AgentUi.SETUP_CANCEL:
            self.dialog_open = False


class _Agents(AgentUi):
    """``AgentUi`` with a scripted driver and an immediate ``wait``."""

    def __init__(self, driver: _SetupDriver) -> None:
        self.driver = driver  # type: ignore[assignment]

    def wait(self, predicate, *, timeout=0.0, interval=0.0, what=""):
        for _ in range(10):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


def test_local_setup_ticks_the_unverified_confirmation_before_start():
    driver = _SetupDriver()
    _Agents(driver).start_local_agent_setup("/tmp/termihub-agent")
    assert driver.running
    assert driver.clicks == [
        AgentUi.SETUP_SOURCE_LOCAL,
        AgentUi.SETUP_ALLOW_UNVERIFIED,
        AgentUi.SETUP_SUBMIT,
    ]


def test_an_already_ticked_confirmation_is_not_unticked():
    driver = _SetupDriver()
    driver.path = "/tmp/termihub-agent"
    driver.allowed = True
    _Agents(driver).submit_agent_setup()
    assert driver.clicks == [AgentUi.SETUP_SUBMIT]
    assert driver.allowed


def test_a_verified_source_submits_without_a_confirmation():
    driver = _SetupDriver(confirm_shown=False)
    _Agents(driver).submit_agent_setup()
    assert driver.clicks == [AgentUi.SETUP_SUBMIT]


def test_a_failed_deploy_closes_its_setup_dialog():
    driver = _SetupDriver()

    class _Failing(_Agents):
        def open_agent_setup(self, name: str) -> None:
            pass

        def _run_agent_setup_deploy(self, name, *, binary, password, expected_path):
            raise AssertionError("setup ended 'agent-setup-failed'")

    with pytest.raises(AssertionError, match="agent-setup-failed"):
        _Failing(driver).deploy_agent_through_setup(
            "a", binary="/tmp/termihub-agent", password="pw", expected_path="/x"
        )
    assert not driver.dialog_open
    assert driver.clicks == [AgentUi.SETUP_CANCEL]
