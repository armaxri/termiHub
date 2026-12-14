"""``AgentUi.delete_agent_definition`` deletes a saved agent connection the user's way (#7524).

The product run's Pi walk saves ``sys-pr-pi-persist-*`` and
``sys-pr-pi-serial-*`` connections on the agent and removed none, so they
piled up in the agent's tree run after run. Its cleanup now deletes them
through the row menu's Delete and its confirmation. This drives the helper
against a fake driver, without an app.
"""

from __future__ import annotations

import time
from typing import Any, Callable, Optional

import pytest

from termihub_harness import AgentUi


class _FakeDriver:
    """Records the UI calls; the row menu opens on the second try, like a stale menu."""

    def __init__(self, ui: "_Ui") -> None:
        self.ui = ui
        self.calls: list[tuple[str, Optional[str]]] = []
        self.menu_tries = 0
        self.confirm_shown = False

    def exists(self, test_id: str) -> bool:
        if test_id.startswith("agent-definition-"):
            return any(f"agent-definition-{d['id']}" == test_id for d in self.ui.defs)
        if test_id == AgentUi.CTX_DEF_DELETE:
            return self.menu_tries >= 2
        if test_id == AgentUi.CONFIRM_DEF_DELETE:
            return self.confirm_shown
        return False

    def press_key(self, key: str, test_id: Optional[str] = None) -> None:
        self.calls.append(("press_key", test_id))

    def scroll_into_view(self, test_id: str) -> None:
        self.calls.append(("scroll_into_view", test_id))

    def context_menu(self, test_id: str) -> None:
        self.menu_tries += 1
        self.calls.append(("context_menu", test_id))

    def click(self, test_id: str) -> None:
        self.calls.append(("click", test_id))
        if test_id == AgentUi.CTX_DEF_DELETE:
            self.confirm_shown = True
        elif test_id == AgentUi.CONFIRM_DEF_DELETE:
            self.ui.defs = [d for d in self.ui.defs if d["id"] != self.ui.deleting]


class _Ui(AgentUi):
    def __init__(self, defs: list[dict[str, Any]], deleting: str) -> None:
        self.defs = defs
        self.deleting = deleting
        self.driver = _FakeDriver(self)  # type: ignore[assignment]

    def agent_definitions(self, agent_id: str) -> list[dict[str, Any]]:
        return list(self.defs)

    def wait(
        self,
        predicate: Callable[[], Any],
        *,
        timeout: float = 5.0,
        interval: float = 0.0,
        what: str = "",
    ) -> Any:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            value = predicate()
            if value:
                return value
        raise AssertionError(f"timed out waiting for {what}")


def test_deletes_through_the_row_menu_and_confirms():
    ui = _Ui([{"id": "d1", "name": "sys-pr-pi-persist-1"}, {"id": "d2"}], deleting="d1")
    ui.delete_agent_definition("agent-1", "d1", timeout=1.0)
    clicks = [target for kind, target in ui.driver.calls if kind == "click"]
    assert clicks == [AgentUi.CTX_DEF_DELETE, AgentUi.CONFIRM_DEF_DELETE]
    assert ("context_menu", "agent-definition-d1") in ui.driver.calls
    assert [d["id"] for d in ui.defs] == ["d2"]


def test_fails_when_the_agent_keeps_the_definition():
    ui = _Ui([{"id": "d1"}], deleting="other")
    with pytest.raises(AssertionError, match="drop the definition d1"):
        ui.delete_agent_definition("agent-1", "d1", timeout=0.2)
