"""``AgentUi.create_agent_definition`` picks selects before it types fields (#8768).

The agent-hosted telnet auto-login test saves a telnet definition whose
Username and Password fields show only once Method is set to Auto-login, so the
helper must pick ``selects`` before it waits for and types ``fields``. This
drives the helper against a fake driver, without an app.
"""

from __future__ import annotations

import time
from typing import Any, Callable

import pytest

from termihub_harness import AgentUi


class _FakeDriver:
    """A definition editor whose login fields show once ``authMethod`` is picked."""

    def __init__(self, ui: "_Ui") -> None:
        self.ui = ui
        self.calls: list[tuple[str, str, str]] = []
        self.values: dict[str, str] = {}

    def exists(self, test_id: str) -> bool:
        if test_id in ("field-username", "field-password"):
            return self.values.get("field-authMethod") == "password"
        return True

    def type(self, test_id: str, text: str) -> None:
        if not self.exists(test_id):
            raise AssertionError(f"{test_id} is not shown")
        self.calls.append(("type", test_id, text))
        self.values[test_id] = text

    def select(self, test_id: str, value: str) -> None:
        self.calls.append(("select", test_id, value))
        self.values[test_id] = value

    def click(self, test_id: str) -> None:
        self.calls.append(("click", test_id, ""))
        if test_id == AgentUi.DEF_EDITOR_SAVE:
            name = self.values[AgentUi.DEF_EDITOR_NAME]
            self.ui.defs.append({"id": "d1", "name": name})


class _Ui(AgentUi):
    def __init__(self) -> None:
        self.defs: list[dict[str, Any]] = []
        self.driver = _FakeDriver(self)  # type: ignore[assignment]

    def require_agent(self, name: str) -> dict[str, Any]:
        return {"id": "agent-1", "name": name}

    def agent_menu_action(self, name: str, action_test_id: str, **_: Any) -> None:
        self.driver.calls.append(("menu", action_test_id, name))

    def agent_definitions(self, agent_id: str) -> list[dict[str, Any]]:
        return list(self.defs)

    def wait(
        self,
        predicate: Callable[[], Any],
        *,
        timeout: float = 1.0,
        interval: float = 0.0,
        what: str = "",
    ) -> Any:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            value = predicate()
            if value:
                return value
        raise AssertionError(f"timed out waiting for {what}")


def test_picks_selects_before_typing_the_fields_they_reveal():
    ui = _Ui()
    saved = ui.create_agent_definition(
        "agent",
        "telnet-def",
        session_type="telnet",
        selects={"authMethod": "password"},
        fields={"host": "telnet-server", "username": "u", "password": "pw"},
    )
    assert saved == {"id": "d1", "name": "telnet-def"}
    steps = [(kind, target) for kind, target, _ in ui.driver.calls if kind in ("select", "type")]
    assert steps == [
        ("type", AgentUi.DEF_EDITOR_NAME),
        ("select", AgentUi.DEF_EDITOR_TYPE),
        ("select", "field-authMethod"),
        ("type", "field-host"),
        ("type", "field-username"),
        ("type", "field-password"),
    ]
    assert ui.driver.calls[-1] == ("click", AgentUi.DEF_EDITOR_SAVE, "")


def test_without_the_select_a_revealed_field_never_shows():
    ui = _Ui()
    with pytest.raises(AssertionError, match="'password' field"):
        ui.create_agent_definition(
            "agent", "telnet-def", session_type="telnet", fields={"password": "pw"}
        )
