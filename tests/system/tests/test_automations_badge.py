"""The Automations activity-bar badge in the real app (#9496, #9519, #9555).

The badge has vitest coverage (``ActivityBar.automations.test.tsx``,
``automationsAttention.test.ts``) that sets the store by hand. This journey
makes the app produce what the badge counts:

1. **A failed run.** An automation whose one step waits 3 s for output that
   never comes is run on a local-shell terminal, and the Connections view is
   shown at once, so the run fails while another view shows. The badge on the
   Automations button reads 1, red (``data-tone=error``), and the button says
   "Automations, 1 run failed".
2. **Seen.** The Automations view is shown with its History left closed, then
   the Connections view shown again: looking at the view saw the failure, so
   the badge is gone (#9555), as the Services badge goes once seen. The closed
   History still names the failed run on its own line: it keeps its own mark.
3. **A blocked schedule.** A schedule is made and switched on for a second
   automation, then that automation is deleted from its row menu (the confirm,
   then the undo window). The schedule is on but blocked ("its automation was
   deleted"): the badge reads 1, amber (``data-tone=notice``), and the button
   says "Automations, 1 schedule blocked".

The schedule is daily at the editor's default time, so it does not fire during
the test: a fired attempt of a schedule whose automation is gone would be a
failure and turn the badge red. Experimental features stay off.
"""

from __future__ import annotations

from typing import Any, Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    WorkflowUi,
    unique_name,
)

pytestmark = pytest.mark.integration

AUTOMATIONS_BUTTON = "activity-bar-automations"
BADGE = "activity-bar-badge-automations"
HISTORY_TOGGLE = "automation-history-toggle"
#: The closed History's own line: how the newest run went, and new failures.
HISTORY_LAST = "automation-history-last"
EDITOR = "schedule-editor-dialog"
CONFIRM_ENABLE = "schedule-enable-confirm"
CONFIRM_DELETE = "confirm-delete-dialog"
#: The failing step's "Give up after (seconds)": long enough to switch views
#: before it fails, short enough not to slow the test.
GIVE_UP_S = 3
#: How long a delete stays undoable (``UNDO_WINDOW_MS``, utils/undoableDelete.ts)
#: plus headroom: the automation leaves the store only once the window ends.
DELETE_BUDGET = 30.0


class TestAutomationsBadge(ConnectionsUi, TabsUi, WorkflowUi, SidebarUi, SettingsUi, SystemTest):
    """A failed run lights the badge red, a look at the view clears it, a blocked one amber."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a dialog open. A rerun's failure counts on
        # top of an unseen earlier one, so mark everything seen: show the
        # Automations view, then leave it (#9555).
        self.dismiss_modals(EDITOR, CONFIRM_ENABLE, CONFIRM_DELETE, "automation-editor-dialog")
        self.show_automations()
        self.switch_to_connections_sidebar()

    # ── reading the badge ────────────────────────────────────────────────────
    def _badge(self) -> Optional[tuple[str, str]]:
        """The badge as ``(count, tone)``, or ``None`` when there is none."""
        if not self.driver.exists(BADGE):
            return None
        count = (self.driver.get_text(BADGE) or "").strip()
        return count, self.driver.get_attribute(BADGE, "data-tone") or ""

    def _button_name(self) -> str:
        """The Automations button's accessible name: the badge is hidden from it."""
        return self.driver.get_attribute(AUTOMATIONS_BUTTON, "aria-label") or ""

    def _expect_badge(self, count: str, tone: str, name: str, what: str) -> None:
        self.wait(lambda: self._badge() == (count, tone), what=what)
        assert self._button_name() == name, self._button_name()

    def _expect_no_badge(self, what: str) -> None:
        self.wait(lambda: self._badge() is None, what=what)
        assert self._button_name() == "Automations", self._button_name()

    def _close_history(self) -> None:
        """Close the Automations History when it is open: the badge must not need it."""
        self.wait(lambda: self.driver.exists(HISTORY_TOGGLE), what="the History section header")
        if self.driver.get_attribute(HISTORY_TOGGLE, "aria-expanded") == "true":
            self.driver.click(HISTORY_TOGGLE)
        self.wait(
            lambda: self.driver.get_attribute(HISTORY_TOGGLE, "aria-expanded") == "false",
            what="the History section closed",
        )

    # ── state ────────────────────────────────────────────────────────────────
    def _runs_of(self, automation_id: str) -> list[dict[str, Any]]:
        runs = self.driver.get_state("automationRuns") or []
        return [r for r in runs if isinstance(r, dict) and r.get("automationId") == automation_id]

    def _schedule(self, name: str) -> Optional[dict[str, Any]]:
        schedules = self.driver.get_state("schedules") or []
        return next((s for s in schedules if isinstance(s, dict) and s.get("name") == name), None)

    # ── authoring ────────────────────────────────────────────────────────────
    def _create_failing_automation(self, name: str, never: str) -> str:
        """One "Wait for output" step that gives up after GIVE_UP_S; return its id."""
        self.open_new_workflow()
        self.add_step("wait-for-output")
        self.driver.type("automation-editor-wfo-pattern-0", never)
        self.driver.type("automation-editor-wfo-timeout-0", str(GIVE_UP_S))
        self.set_name(name)
        self.save_workflow()
        automation_id = self.workflow_id(name)
        step = self._first_step(automation_id)
        assert step.get("kind") == "wait-for-output", step
        assert step.get("timeoutMs") == GIVE_UP_S * 1000, step
        return automation_id

    def _first_step(self, automation_id: str) -> dict[str, Any]:
        """The stored automation's first step."""
        workflows = self.driver.get_state("workflows") or []
        found = next((w for w in workflows if w.get("id") == automation_id), None)
        assert found is not None and found.get("steps"), found
        return found["steps"][0]

    def _create_enabled_schedule(self, name: str, automation_id: str, connection_id: str) -> str:
        """Schedule the automation daily on the connection, switch it on; return its id."""
        self.automation_menu(automation_id, "schedule")
        self.wait(lambda: self.driver.exists(EDITOR), what="the schedule editor")
        self.driver.type("schedule-editor-name", name)
        checkbox = f"schedule-editor-connection-{connection_id}"
        self.wait(lambda: self.driver.exists(checkbox), what="the target connection checkbox")
        self.driver.click(checkbox)
        self.driver.click("schedule-editor-closed-skip")
        # Left daily at its default time: it must not fire during the test.
        self.wait(
            lambda: "Still needed:" not in self.driver.get_text("schedule-editor-summary"),
            what="nothing to be missing",
        )
        self.driver.click("schedule-editor-save")
        self.wait(lambda: not self.driver.exists(EDITOR), what="the schedule editor to close")
        schedule = self.wait(lambda: self._schedule(name), what=f"the saved schedule {name!r}")
        assert schedule["rule"]["kind"] == "daily", schedule["rule"]
        assert schedule["action"] == {"kind": "automation", "automationId": automation_id}
        schedule_id = schedule["id"]

        self.open_automation_schedules()
        toggle = f"schedule-enable-{schedule_id}"
        self.wait(lambda: self.driver.exists(toggle), what="the schedule's Switch on button")
        self.driver.click(toggle)
        self.wait(lambda: self.driver.exists(CONFIRM_ENABLE), what="the enable confirmation")
        self.driver.click(f"{CONFIRM_ENABLE}-confirm")
        self.wait(
            lambda: (self._schedule(name) or {}).get("enabled"), what="the schedule switched on"
        )
        return schedule_id

    def _delete_automation(self, automation_id: str, name: str) -> None:
        """Row menu ▸ Delete; the confirm (a schedule uses it, so it always asks)."""
        self.automation_menu(automation_id, "delete")
        self.wait(lambda: self.driver.exists(CONFIRM_DELETE), what="the delete confirm")
        text = self.driver.get_text(CONFIRM_DELETE) or ""
        assert name in text, f"the delete confirm does not name the automation: {text!r}"
        self.driver.click("confirm-delete-confirm")
        self.wait(
            lambda: not any(
                a.get("id") == automation_id for a in self.driver.get_state("automations") or []
            ),
            timeout=DELETE_BUDGET,
            what="the delete to be stored once the undo window ends",
        )

    # ── the journey ──────────────────────────────────────────────────────────
    def test_failed_run_then_seen_then_blocked_schedule(self):
        conn_name = unique_name("badge-target")
        self.create_local_connection(conn_name)
        connection_id = self.require_stable_connection(conn_name)["id"]
        # Connect from the sidebar: the tab carries the saved connection's id,
        # and it is the active terminal the row's Run types into.
        self.connect_connection(conn_name)
        self.wait(
            lambda: (self.find_tab(conn_name) or {}).get("connectionId") == connection_id,
            what=f"the {conn_name!r} terminal tab",
        )

        failing_name = unique_name("badge-fails")
        failing_id = self._create_failing_automation(failing_name, unique_name("NEVER_PRINTED"))
        self.switch_to_connections_sidebar()
        self._expect_no_badge("no badge before anything failed")

        # 1. The run fails while the Connections view shows.
        before = len(self._runs_of(failing_id))
        self.run_automation(failing_id)
        self.switch_to_connections_sidebar()
        runs = self.wait(
            lambda: (lambda r: r if len(r) > before else None)(self._runs_of(failing_id)),
            timeout=GIVE_UP_S + 30.0,
            what="the run to end",
        )
        assert [r.get("status") for r in runs[before:]] == ["failed"], runs[before:]
        assert self.driver.get_state("sidebarView") == "connections"
        self._expect_badge("1", "error", "Automations, 1 run failed", "a red badge of 1")

        # 2. The view was looked at, its History closed: the failure is seen,
        # the badge goes (#9555). The closed History still names the run.
        self.show_automations()
        self._close_history()
        assert self._badge() is None, "the badge shows while the Automations view shows"
        self.wait(
            lambda: self.driver.exists(HISTORY_LAST), what="the closed History's last-run line"
        )
        self.switch_to_connections_sidebar()
        self._expect_no_badge("the badge to go once the view was looked at, History closed")

        # 3. A schedule that is on, whose automation is then deleted: blocked.
        assert not self.driver.get_state("schedulesPaused"), "scheduling is paused"
        target_name = unique_name("badge-scheduled")
        target_id = self.create_typed_automation(target_name, ["echo badge-tick\\r"])
        schedule_name = unique_name("badge-sched")
        schedule_id = self._create_enabled_schedule(schedule_name, target_id, connection_id)
        self._delete_automation(target_id, target_name)
        schedule = self._schedule(schedule_name)
        assert schedule is not None and schedule.get("enabled"), schedule
        assert not schedule.get("history"), f"the schedule fired: {schedule.get('history')}"
        assert schedule["id"] == schedule_id
        self.switch_to_connections_sidebar()
        self._expect_badge(
            "1", "notice", "Automations, 1 schedule blocked", "an amber badge of 1"
        )
