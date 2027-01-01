"""A schedule row's Run now…, Stop and Duplicate through the real app (#9563).

#9551 put **Run now…** at the head of a schedule's row menu (and **Stop** in its
place while the schedule runs), added **Duplicate**, and gave a schedule that
did not run the shared reason line under its row. #9564 made the History name
the schedule of such a run: "by you, from schedule “X”". Rust manager tests,
vitest and a gallery shot cover the parts; this journey drives them in the real
app, where the backend's ``run_schedule_now`` fires to the window, the window
types into a connected local shell and reports back, and the row's Stop reaches
the run through ``scheduledRunStops``.

Nothing here waits for a rule: Run now… starts a run at once. The schedules use
a once-a-day interval rule, anchored when they are switched on, so no due run
can fire into the journey, and the assertion that Run now… leaves the rule's
next run alone compares a time a day away.

The journey, on one local-shell connection opened from the sidebar:

1. **Run now…** on a switched-on schedule of a one-step typing automation: the
   confirmation comes up, the automation types into the terminal, the attempt
   completes as ``manual``, its run is the user's (origin ``manual``), the next
   run did not move, and the History row and details name the schedule.
2. **Stop**: a schedule of a slow automation (a command, then a 60 s wait) runs
   now; while it runs the row menu leads with Stop instead of Run now…, and
   choosing it ends the run as canceled long before the wait is over.
3. **Duplicate**: the copy is "Copy of …", right after the original, switched
   off and unconfirmed, and its first switch-on asks for the hosts again.
4. **Reason line**: with the terminal closed, Run now… on the switched-on
   schedule is skipped ("Skip it" was chosen for a closed connection), and the
   row says so under it, with History as its step.

Experimental features stay off; none of this needs them.
"""

from __future__ import annotations

import time
from typing import Any, Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    WorkflowUi,
    unique_name,
)

pytestmark = pytest.mark.integration

EDITOR = "schedule-editor-dialog"
ENABLE_CONFIRM = "schedule-enable-confirm"
RUN_NOW_CONFIRM = "schedule-run-now-confirm"
AUTOMATION_EDITOR = "automation-editor-dialog"

#: A once-a-day interval: switched on, its next run is a day away (in minutes).
DAILY_MINUTES = 24 * 60
#: How long the slow automation waits after its command, in seconds.
SLOW_WAIT_S = 60
#: Budget for a Run now… to settle: the fire, the typing and the report.
RUN_BUDGET = 60.0

#: Items of a schedule row's menu that come after its first one (#9551).
LATER_ITEMS = ("toggle", "history", "edit", "rename", "duplicate", "delete")


class TestScheduleRunNow(
    WorkflowUi, ConnectionsUi, TabsUi, TerminalUi, SidebarUi, SettingsUi, SystemTest
):
    """Run now…, Stop, Duplicate and the reason line of a schedule row."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a dialog or a row menu open, or a schedule
        # switched on or still running its slow automation.
        self.dismiss_modals(EDITOR, ENABLE_CONFIRM, RUN_NOW_CONFIRM, AUTOMATION_EDITOR)
        self.dismiss_context_menu()
        self.driver.force_hover(None)
        self._open_schedules()
        for s in self._schedules():
            if s.get("enabled"):
                self.driver.click(f"schedule-enable-{s['id']}")
        self.wait(
            lambda: not any(s.get("enabled") or s.get("running") for s in self._schedules()),
            timeout=SLOW_WAIT_S + 30.0,
            interval=1.0,
            what="leftover schedules to switch off and settle",
        )

    # ── state ────────────────────────────────────────────────────────────────
    def _schedules(self) -> list[dict[str, Any]]:
        return [s for s in self.driver.get_state("schedules") or [] if isinstance(s, dict)]

    def _schedule(self, schedule_id: str) -> dict[str, Any]:
        found = next((s for s in self._schedules() if s.get("id") == schedule_id), None)
        assert found is not None, f"schedule {schedule_id} disappeared"
        return found

    def _run_record(self, run_id: str) -> Optional[dict[str, Any]]:
        runs = self.driver.get_state("automationRuns") or []
        return next((r for r in runs if isinstance(r, dict) and r.get("id") == run_id), None)

    # ── authoring ────────────────────────────────────────────────────────────
    def _open_schedules(self) -> None:
        """The one schedules list: the Automations sidebar's Schedules section (#5860)."""
        self.open_automation_schedules()
        self.wait(lambda: self.driver.exists("schedules-section"), what="the Schedules list")

    def _create_schedule(self, name: str, automation_id: str, connection_id: str) -> str:
        """Schedule the automation once a day on the connection, skipping it when
        closed; return its id. A new schedule starts off."""
        self.automation_menu(automation_id, "schedule")
        self.wait(lambda: self.driver.exists(EDITOR), what="the schedule editor")
        self.driver.type("schedule-editor-name", name)
        checkbox = f"schedule-editor-connection-{connection_id}"
        self.wait(lambda: self.driver.exists(checkbox), what="the target connection checkbox")
        self.driver.click(checkbox)
        self.driver.click("schedule-editor-closed-skip")
        self.driver.select("schedule-editor-rule-kind", "interval")  # it starts as daily (#6050)
        self.wait(lambda: self.driver.exists("schedule-editor-every"), what="the minutes")
        self.driver.type("schedule-editor-every", str(DAILY_MINUTES))
        self.wait(lambda: not self.is_blocked("schedule-editor-save"), what="Save to enable")
        self.driver.click("schedule-editor-save")
        self.wait(lambda: not self.driver.exists(EDITOR), what="the schedule editor to close")
        schedule = self.wait(
            lambda: next((s for s in self._schedules() if s.get("name") == name), None),
            what=f"the saved schedule {name!r}",
        )
        assert schedule["rule"] == {"kind": "interval", "everyMinutes": DAILY_MINUTES}
        assert not schedule["enabled"], "a new schedule must start off"
        return schedule["id"]

    def _switch_on(self, schedule_id: str) -> None:
        """Switch on from the row: a first switch-on asks for the hosts (#5226)."""
        self._open_schedules()
        toggle = f"schedule-enable-{schedule_id}"
        self.wait(lambda: self.driver.exists(toggle), what="the schedule's Switch on button")
        self.driver.click(toggle)
        self.wait(lambda: self.driver.exists(ENABLE_CONFIRM), what="the switch-on confirmation")
        self.driver.click(f"{ENABLE_CONFIRM}-confirm")
        self.wait(lambda: self._schedule(schedule_id).get("enabled"), what="the schedule on")
        assert self._schedule(schedule_id).get("confirmedAt"), "switch-on was not confirmed"

    def _switch_off(self, schedule_id: str) -> None:
        self._open_schedules()
        self.driver.click(f"schedule-enable-{schedule_id}")
        self.wait(lambda: not self._schedule(schedule_id).get("enabled"), what="the schedule off")

    # ── the row menu ─────────────────────────────────────────────────────────
    def _open_menu(self, schedule_id: str, sentinel: str) -> None:
        """Open the row's "…" menu and wait for the ``sentinel`` item in it."""
        self._open_schedules()
        row = f"schedule-item-{schedule_id}"
        more = f"schedule-more-{schedule_id}"
        self.wait(lambda: self.driver.exists(row), what=f"the row {row}")
        self.driver.force_hover(row)
        self.wait(lambda: self.driver.exists(more), what='the row\'s "…" button')
        # A re-render can close the menu between its mount and the check; open
        # it once more then.
        for attempt in range(3):
            if not self.driver.exists(sentinel):
                self.driver.click(more)
            try:
                self.wait(
                    lambda: self.driver.exists(sentinel), timeout=10.0, what=f"the item {sentinel}"
                )
                return
            except AssertionError:
                if attempt == 2:
                    raise

    def _close_menu(self, item: str) -> None:
        self.driver.press_key("Escape", item)
        self.wait(lambda: not self.driver.exists(item), what="the row menu to close")
        self.driver.force_hover(None)

    def _choose(self, item: str) -> None:
        """Choose an item of the open menu; the menu closes."""
        self.driver.click(item)
        self.wait(lambda: not self.driver.exists(item), what="the row menu to close")
        self.driver.force_hover(None)

    def _assert_leads_menu(self, schedule_id: str, first: str) -> None:
        """The open menu's ``first`` item sits above every later item (#9551)."""
        top = self.driver.measure_element(first)["rect"]["y"]
        for name in LATER_ITEMS:
            later = f"schedule-menu-{name}-{schedule_id}"
            if not self.driver.exists(later):
                continue
            y = self.driver.measure_element(later)["rect"]["y"]
            assert top < y, f"{first} (y={top}) is not above {later} (y={y})"

    def _run_now(self, schedule_id: str, *, expect_skips: bool = True) -> None:
        """The row menu's Run now…: it leads the menu and asks once before it runs."""
        item = f"schedule-menu-run-now-{schedule_id}"
        self._open_menu(schedule_id, item)
        assert not self.driver.exists(f"schedule-menu-stop-{schedule_id}"), "Stop while idle"
        self._assert_leads_menu(schedule_id, item)
        assert not self.is_blocked(item), f"Run now… is off: {self.driver.get_text(item)!r}"
        self._choose(item)
        self.wait(lambda: self.driver.exists(RUN_NOW_CONFIRM), what="the Run now confirmation")
        if expect_skips:
            # "Skip it" was chosen for a closed connection: the question says so.
            connects = self.driver.get_text("schedule-run-now-connects").strip()
            assert connects == "A connection that is not open now is skipped.", connects
        self.driver.click(f"{RUN_NOW_CONFIRM}-confirm")
        self.wait(
            lambda: not self.driver.exists(RUN_NOW_CONFIRM), what="the confirmation to close"
        )

    def _wait_settled(self, schedule_id: str, count: int, what: str) -> dict[str, Any]:
        """Wait until ``count`` attempts are recorded and none is in flight; the newest."""

        def settled() -> Optional[dict[str, Any]]:
            s = self._schedule(schedule_id)
            history = list(s.get("history") or [])
            return history[0] if len(history) >= count and not s.get("running") else None

        return self.wait(settled, timeout=RUN_BUDGET, interval=0.5, what=what)

    # ── the journey ──────────────────────────────────────────────────────────
    def test_run_now_stop_duplicate_and_reason_line(self):
        conn_name = unique_name("runnow-target")
        self.create_local_connection(conn_name)
        connection_id = self.require_stable_connection(conn_name)["id"]
        # Connect from the sidebar: that tab carries the saved connection's id,
        # which is what a schedule targets (#5257).
        self.connect_connection(conn_name)
        tab = self.wait(
            lambda: (lambda t: t if (t or {}).get("connectionId") == connection_id else None)(
                self.find_tab(conn_name)
            ),
            what=f"the {conn_name!r} terminal tab for connection {connection_id}",
        )
        tab_id = tab["id"]

        # ── 1. Run now… ──────────────────────────────────────────────────────
        marker = unique_name("RUNNOW").replace("-", "_")
        macro_id = self.create_typed_automation(unique_name("runnow-macro"), [f"echo {marker}\\r"])
        name = unique_name("runnow")
        schedule_id = self._create_schedule(name, macro_id, connection_id)
        self._switch_on(schedule_id)
        next_run = self.wait(
            lambda: self._schedule(schedule_id).get("nextRunAt"), what="the next run time"
        )
        assert not self._schedule(schedule_id).get("history"), "it ran before Run now…"

        self._run_now(schedule_id)
        self.wait_for_output(marker, tab_id=tab_id, timeout=RUN_BUDGET)
        attempt = self._wait_settled(schedule_id, 1, "the Run now… attempt to settle")
        assert attempt.get("outcome") == "completed", attempt
        assert attempt.get("manual") is True, f"Run now… was not recorded as manual: {attempt}"
        assert not attempt.get("catchUp"), attempt
        s = self._schedule(schedule_id)
        assert s.get("lastResult") == attempt, (s.get("lastResult"), attempt)
        assert s.get("nextRunAt") == next_run, (
            f"Run now… moved the rule's next run: {next_run} -> {s.get('nextRunAt')}"
        )
        assert s.get("enabled"), "Run now… switched the schedule off"
        run_ids = attempt.get("runIds") or []
        assert len(run_ids) == 1, attempt
        run_id = run_ids[0]
        record = self.wait(lambda: self._run_record(run_id), what="the run's History record")
        assert record.get("origin") == "manual", f"a Run now… run is the user's: {record}"
        assert record.get("status") == "completed", record

        # The History names the schedule as well as you (#9564).
        self.open_automation_history()
        tag = f"automation-run-tag-{run_id}"
        self.wait(lambda: self.driver.exists(tag), what="the run's History row")
        expected_tag = f"by you, from schedule “{name}”"
        tag_text = " ".join(self.driver.get_text(tag).split())
        assert tag_text == expected_tag, tag_text
        self.driver.click(f"automation-run-toggle-{run_id}")
        origin = f"automation-run-origin-{run_id}"
        self.wait(lambda: self.driver.exists(origin), what="the run's details")
        expected_origin = f"You, from schedule “{name}”"
        origin_text = " ".join(self.driver.get_text(origin).split())
        assert origin_text == expected_origin, origin_text
        self.driver.click(f"automation-run-toggle-{run_id}")

        # ── 2. Stop ──────────────────────────────────────────────────────────
        slow_marker = unique_name("RUNNOW_SLOW").replace("-", "_")
        slow_name = unique_name("runnow-slow")
        self.open_new_workflow()
        self.add_step("send-command")
        self.set_command(0, f"echo {slow_marker}")
        self.add_step("wait")
        self.driver.type("automation-editor-step-delay-1", str(SLOW_WAIT_S))
        self.set_name(slow_name)
        self.save_workflow()
        slow_id = self.workflow_id(slow_name)
        slow_schedule = unique_name("runnow-stop")
        slow_schedule_id = self._create_schedule(slow_schedule, slow_id, connection_id)

        # Run now… needs no switch-on: this run is confirmed in its own question.
        started = time.monotonic()
        self._run_now(slow_schedule_id)
        self.wait(
            lambda: self._schedule(slow_schedule_id).get("running"), what="the schedule running"
        )
        self.wait_for_output(slow_marker, tab_id=tab_id, timeout=RUN_BUDGET)
        stop = f"schedule-menu-stop-{slow_schedule_id}"
        self._open_menu(slow_schedule_id, stop)
        assert not self.driver.exists(f"schedule-menu-run-now-{slow_schedule_id}"), (
            "Run now… is offered while the schedule runs"
        )
        self._assert_leads_menu(slow_schedule_id, stop)
        # Its Stop is registered once the run types in this window.
        self.wait(lambda: not self.is_blocked(stop), what="Stop to be available")
        self._choose(stop)
        attempt = self._wait_settled(slow_schedule_id, 1, "the stopped run to settle")
        elapsed = time.monotonic() - started
        assert attempt.get("outcome") == "cancelled", attempt
        assert attempt.get("manual") is True, attempt
        assert elapsed < SLOW_WAIT_S, f"the run ended after {elapsed:.0f}s: Stop did not end it"
        stopped_ids = attempt.get("runIds") or []
        assert stopped_ids, attempt
        stopped = self.wait(
            lambda: self._run_record(stopped_ids[0]), what="the stopped run's record"
        )
        assert stopped.get("status") == "cancelled", stopped
        assert stopped.get("origin") == "manual", stopped
        # Idle again, the menu leads with Run now… once more.
        run_now = f"schedule-menu-run-now-{slow_schedule_id}"
        self._open_menu(slow_schedule_id, run_now)
        assert not self.driver.exists(stop), "Stop is still offered after the run ended"
        self._close_menu(run_now)

        # ── 3. Duplicate ─────────────────────────────────────────────────────
        duplicate = f"schedule-menu-duplicate-{schedule_id}"
        self._open_menu(schedule_id, duplicate)
        self._choose(duplicate)
        copy_name = f"Copy of {name}"
        copy = self.wait(
            lambda: next((x for x in self._schedules() if x.get("name") == copy_name), None),
            what=f"the copy {copy_name!r}",
        )
        copy_id = copy["id"]
        original = self._schedule(schedule_id)
        assert copy_id != schedule_id
        assert not copy.get("enabled"), f"the copy is switched on: {copy}"
        assert not copy.get("confirmedAt"), f"the copy kept the confirmation: {copy}"
        assert not copy.get("history"), f"the copy kept the history: {copy}"
        for key in ("action", "targets", "rule"):
            assert copy.get(key) == original.get(key), (key, copy.get(key), original.get(key))
        ids = [x.get("id") for x in self._schedules()]
        assert ids.index(copy_id) == ids.index(schedule_id) + 1, f"the copy is not next: {ids}"
        self.wait(
            lambda: self.driver.exists(f"schedule-item-{copy_id}"), what="the copy's row"
        )
        # Its first switch-on asks for the hosts again.
        self._switch_on(copy_id)
        self._switch_off(copy_id)

        # ── 4. The reason line ───────────────────────────────────────────────
        assert not self.driver.exists(f"schedule-reason-{schedule_id}"), (
            "a schedule whose last run completed shows a reason line"
        )
        self.close_tab(tab_id)
        self.wait(lambda: self.find_tab(conn_name) is None, what="the terminal tab to close")
        self._run_now(schedule_id)
        attempt = self._wait_settled(schedule_id, 2, "the Run now… with no open terminal")
        assert attempt.get("outcome") == "skipped", attempt
        assert attempt.get("manual") is True, attempt
        assert self._schedule(schedule_id).get("nextRunAt") == next_run
        reason = f"schedule-reason-{schedule_id}"
        self._open_schedules()
        self.wait(lambda: self.driver.exists(reason), what="the row's reason line")
        reason_text = " ".join(self.driver.get_text(reason).split())
        assert "Last run skipped" in reason_text, reason_text
        assert self.driver.exists(f"schedule-reason-step-history-{schedule_id}"), (
            "the reason line offers no History step"
        )
        self._switch_off(schedule_id)
