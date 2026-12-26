"""Product run: one Automation history with unified origin labels (#5818, slice 9).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). Since slice 9 the Macros and Workflows
sidebars show one history panel: every run, macro playbacks and workflow runs
alike, newest first. A row shows the name, then the outcome, the time and how it
started ("by you", "from palette", "by <caller>"), the same filtered or not
(#6318); the run's origin, outcome, steps and terminals open behind the row. Who started a run
reads "You", "Hotkey", "Trigger", "Schedule" or, for a run another automation
started, that automation's name as a link to its run (#6211; "Another
automation" when no name was recorded).

Steps: a local-shell terminal; a macro and a workflow whose second step runs
that macro; the macro played from its row (one "You" record) and from
the command palette (one "You" record that says so), the workflow run
from its row (one record for the workflow, one record for the macro
that names the workflow); each new row graded at rest and opened; the history
narrowed to the macro from its row and shown in the Automations sidebar too; the
macro's history cleared after a confirmation while the workflow's run stays.

The ``test_grade_*`` functions grade fixed records without an app and run in
the normal lane.
"""

from __future__ import annotations

import sys
from typing import Any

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
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.automation_history import (
    ORIGIN_LABELS,
    ORIGIN_TAGS,
    caller_link_problems,
    clear_confirm_problems,
    filtered_problems,
    new_runs,
    origin_label,
    origin_problems,
    origin_tag,
    outcome_word_problems,
    record_problems,
    row_problems,
    run_target,
    tag_prefix_problems,
    time_kept_problems,
)
from termihub_harness.product_run.automation_steps import AutomationPhaseUi
from termihub_harness.product_run.ssh_steps import SshPhaseUi


# ── app-free grade tests ──────────────────────────────────────────────────
def _run(rid: str, automation_id: str, origin: str = "manual", **over: Any) -> dict[str, Any]:
    return {"id": rid, "automationId": automation_id, "origin": origin, **over}


def test_grade_five_unified_labels():
    assert set(ORIGIN_LABELS.values()) == {
        "You",
        "Hotkey",
        "Trigger",
        "Schedule",
        "Another automation",
    }


def test_grade_new_runs_since_a_snapshot():
    stored = [_run("r3", "m"), _run("r2", "w"), _run("r1", "m")]
    assert [r["id"] for r in new_runs(stored, ["r1", "r2"])] == ["r3"]
    assert new_runs(None, []) == []


def test_grade_one_record_per_automation_with_its_origin():
    runs = [_run("r2", "w"), _run("r1", "m", "run-by-automation")]
    assert record_problems(runs, {"w": "manual", "m": "run-by-automation"}) == []


def test_grade_missing_duplicate_or_mislabeled_records_fail():
    nested_missing = [_run("r1", "w")]
    assert record_problems(nested_missing, {"w": "manual", "m": "run-by-automation"}) == [
        "0 records for m, want 1"
    ]
    twice = [_run("r1", "m"), _run("r2", "m")]
    assert record_problems(twice, {"m": "manual"}) == ["2 records for m, want 1"]
    mislabeled = [_run("r1", "m", "manual")]
    assert record_problems(mislabeled, {"m": "palette"}) == [
        "the record for m says 'manual', want 'palette'"
    ]


def test_grade_row_at_rest_says_outcome_time_and_terminal():
    row = "Deploy Completed today 02:00 prod-web"
    assert row_problems(row, "Deploy", "completed", "today 02:00", "prod-web") == []
    assert row_problems("Deploy Stopped today 02:00", "Deploy", "cancelled", "today 02:00") == []


def test_grade_row_punctuation_is_not_settings_text():
    # A ", " before the outcome (as an older row said it to assistive tech
    # only) is not settings text (2026-11-28).
    row = "History macro, Completedpr-hist-local today 13:23"
    assert row_problems(row, "History macro", "completed", "today 13:23", "pr-hist-local") == []
    assert row_problems(
        "Deploy · Completed today 02:00", "Deploy", "completed", "today 02:00"
    ) == []


def test_grade_row_names_its_terminal():
    # Two runs of one automation on two terminals, same trigger and second (#7246).
    one = "Deploy smoke by you · on pr-auto-ssh · 18:18:05 · Completed"
    two = "Deploy smoke by you · on pr-auto-local · 18:18:05 · Completed"
    args = ("Deploy smoke", "completed", "18:18:05")
    assert row_problems(one, *args, "pr-auto-ssh", origin="manual") == []
    assert row_problems(two, *args, "pr-auto-local", origin="manual") == []
    # The other twin's terminal is not this row's.
    wrong = row_problems(two, *args, "pr-auto-ssh", origin="manual")
    assert any("pr-auto-ssh" in p for p in wrong)
    fan_out = "Deploy smoke by you · on web-1 +1 · 18:18:05 · Completed"
    assert row_problems(fan_out, *args, "web-1", origin="manual") == []
    # A bare "on" with no terminal named is settings text.
    bare = "Deploy smoke by you · on · 18:18:05 · Completed"
    assert row_problems(bare, *args, origin="manual") != []


def test_run_target_reads_either_record_shape():
    assert run_target({"targetLabel": "db-1"}) == "db-1"
    assert run_target({"targetLabels": ["web-1", "web-2"]}) == "web-1"
    assert run_target({}) == ""


def test_grade_row_allows_the_trigger_of_its_run():
    # The live row text of a palette run (#6318), origin first (#6700).
    row = "History macro eb87610afrom palette·today 01:17:59·Completed"
    name, when = "History macro eb87610a", "today 01:17:59"
    assert row_problems(row, name, "completed", when, origin="palette") == []
    hotkey = "Deploy by hotkey · today 02:00 · Completed"
    assert row_problems(hotkey, "Deploy", "completed", "today 02:00", origin="hotkey") == []
    you = "Deploy by you · today 02:00 · Completed"
    assert row_problems(you, "Deploy", "completed", "today 02:00", origin="manual") == []
    nested = "Callee by History caller eb87610a · today 02:00 · Completed"
    assert (
        row_problems(
            nested,
            "Callee",
            "completed",
            "today 02:00",
            origin="run-by-automation",
            started_by_name="History caller eb87610a",
        )
        == []
    )
    # The outcome every row shares does not lead (#6700).
    old_order = row_problems(
        "Deploy Completed · today 02:00 · by you", "Deploy", "completed", "today 02:00",
        origin="manual",
    )
    assert any("leads with 'Completed'" in p for p in old_order)
    # Every row says how it started: a palette run whose row does not fails.
    missing = row_problems(
        "Deploy Completed · today 02:00", "Deploy", "completed", "today 02:00", origin="palette"
    )
    assert any("does not say 'from palette'" in p for p in missing)
    # The trigger is allowed only for its own origin: on a manual run it is settings text.
    manual = row_problems(row, name, "completed", when, origin="manual")
    assert any("settings text" in p and "from palette" in p for p in manual)
    # Other words beside the trigger still fail.
    extra = row_problems(row + " · prod-web", name, "completed", when, origin="palette")
    assert any("settings text" in p and "prod-web" in p for p in extra)


def test_grade_origin_tag_names_the_caller_and_schedule():
    assert origin_tag("manual") == "by you"
    assert origin_tag("run-by-automation") == "by another automation"
    assert origin_tag("run-by-automation", "Caller") == "by Caller"
    assert origin_tag("scheduled", schedule="Nightly") == "by schedule \u201cNightly\u201d"
    assert set(ORIGIN_TAGS) == set(ORIGIN_LABELS)


def test_grade_filtered_clear_offers_nothing_wider():
    assert clear_confirm_problems("Clear 3 runs", False, 3) == []
    assert clear_confirm_problems("Clear 1 run", False, 1) == []
    assert clear_confirm_problems("Clear this history", False, 3) == [
        "the confirm button reads 'Clear this history', want 'Clear 3 runs'"
    ]
    assert clear_confirm_problems("Clear 3 runs", True, 3) == [
        "the filtered confirmation also offers to clear every automation"
    ]


def test_grade_time_kept_across_the_filter():
    full = {"a": "today 01:18:00", "b": "today 01:18:30"}
    assert time_kept_problems({"a": "today 01:18:00"}, full) == []
    assert time_kept_problems({"a": "today 01:18"}, full) == [
        "a reads 'today 01:18' filtered, 'today 01:18:00' in the full list"
    ]


def test_grade_row_with_settings_fails():
    problems = row_problems(
        "Completed Deploy just now 3/3 · prod-web", "Deploy", "completed", "just now"
    )
    assert any("step count" in p for p in problems)
    assert any("settings text" in p and "prod-web" in p for p in problems)
    silent = row_problems("Deploy today 02:00", "Deploy", "failed", "today 02:00", "prod-web")
    assert any("does not say 'Failed'" in p for p in silent)
    assert any("does not name 'prod-web'" in p for p in silent)
    assert row_problems("Other just now", "Deploy", "completed", "just now")[0].startswith(
        "the row does not name"
    )


def test_grade_trigger_prefix_is_never_cut():
    row = {"rect": {"x": 0, "y": 0, "width": 200, "height": 30}}

    def prefix(text: str, x: float, width: float, scroll: float | None = None):
        return {
            "text": text,
            "rect": {"x": x, "y": 0, "width": width, "height": 14},
            "scrollWidth": width if scroll is None else scroll,
            "clientWidth": width,
        }

    assert tag_prefix_problems(prefix("by ", 120, 14), row) == []
    # #6326: the nested run's "by History caller" was gone, leaving "· ec8811".
    assert tag_prefix_problems(prefix("from palette", 150, 40, scroll=60), row) == [
        "the trigger's 'from palette' is cut"
    ]
    outside = ["the trigger's 'by' is outside the row"]
    assert tag_prefix_problems(prefix("by", 199, 0), row) == outside
    assert tag_prefix_problems(prefix("by", 190, 14), row) == outside
    # #8076: a too-narrow row leaves the whole trigger part out (no box at all).
    left_out = {"text": "by", "rect": {"x": 0, "y": 0, "width": 0, "height": 0}}
    assert tag_prefix_problems(left_out, row) == []
    assert tag_prefix_problems({"text": ""}, row) == [
        "the row says nothing of how the run started"
    ]


def test_grade_outcome_is_a_visible_word():
    assert outcome_word_problems("Completed", "completed") == []
    # #9095: a tolerated-failure row says what failed; its icon says "Completed".
    assert outcome_word_problems("2 steps failed", "completed", 2) == []
    assert outcome_word_problems("1 step failed", "completed", 1) == []
    assert outcome_word_problems("Stopped", "cancelled") == []
    assert outcome_word_problems("", "completed") == [
        "the row's visible outcome reads '', want 'Completed'"
    ]


def test_grade_origin_label_when_opened():
    assert origin_problems("You", "manual") == []
    assert origin_problems("You · From the command palette", "palette") == []
    assert origin_problems("Another automation", "run-by-automation") == []
    assert origin_problems("You", "palette") == ["a palette run does not say so: 'You'"]
    assert origin_problems("Workflow step", "run-by-automation") == [
        "origin reads 'Workflow step', want 'Another automation'"
    ]
    assert origin_problems("x", "bogus") == ["unknown origin 'bogus'"]


def test_grade_origin_names_the_calling_automation():
    # #6211: a nested run names the automation that started it, when recorded.
    name = "History caller 7a71e1b1"
    assert origin_problems(name, "run-by-automation", name) == []
    assert origin_problems("Another automation", "run-by-automation", "History caller") == [
        "origin reads 'Another automation', want 'History caller'"
    ]
    assert origin_label("run-by-automation") == "Another automation"
    assert origin_label("manual", "ignored") == "You"


def test_grade_caller_link():
    nested = {
        "id": "n",
        "origin": "run-by-automation",
        "startedByName": "Caller",
        "startedByRunId": "c",
    }
    assert caller_link_problems(nested, True, ["n", "c"]) == []
    assert caller_link_problems(nested, False, ["n", "c"]) == [
        "n names its caller without a link to run c"
    ]
    # The caller's run is not recorded (cleared): plain name, no link.
    assert caller_link_problems(nested, False, ["n"]) == []
    assert caller_link_problems(nested, True, ["n"]) == [
        "n links to a caller run that is not recorded"
    ]
    assert caller_link_problems({"id": "m", "origin": "manual"}, False, ["m"]) == []


def test_grade_filtered_list():
    runs = [_run("r1", "m"), _run("r2", "w"), _run("r3", "m")]
    assert filtered_problems(["r1", "r3"], runs, "m") == []
    assert filtered_problems(["r1", "r2"], runs, "m") == [
        "runs of other automations listed: ['r2']",
        "runs of the automation missing: ['r3']",
    ]


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunAutomationHistory(
    ProductRunUi,
    SshPhaseUi,
    AutomationPhaseUi,
    WorkflowUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    SystemTest,
):
    phase = "Automation history"
    request_timeout = 60.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}
    runs: list[dict[str, Any]] = []
    #: Each run's time as the full list shows it, to compare with the filtered one.
    row_times: dict[str, str] = {}

    def _all_runs(self) -> list[dict[str, Any]]:
        return self._state_list("automationRuns")

    def _await_records(self, before: list[str], expected: dict[str, str]) -> list[dict[str, Any]]:
        """Wait for exactly the ``expected`` records since ``before``; return them."""
        fresh = self.wait(
            lambda: (lambda r: r if not record_problems(r, expected) else None)(
                new_runs(self._all_runs(), before)
            ),
            what=f"one new record each for {sorted(expected)}",
        )
        self.evidence(
            "new records: " + "; ".join(f"{r['automationId']} {r.get('origin')}" for r in fresh)
        )
        return fresh

    def _played(self, marker: str, count: int) -> None:
        tab = self.ids["tab"]
        self.wait(
            lambda: self.driver.read_terminal(tab).count(marker) >= count,
            what=f"{count}x {marker} in the terminal",
        )

    def test_00_terminal(self):
        with self.step(
            "automation-history.terminal",
            "A local-shell terminal to run on",
            expect="one local-shell terminal tab at a prompt",
        ):
            name = f"pr-hist-local-{self.tag}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(name, connect=True)
            self.ids["tab"] = self.tab_id_of(name)
            self.wait_connected(self.ids["tab"])
            self.evidence(self.echo_round_trip(self.ids["tab"], f"PR_HIST_{self.tag}"))

    def test_10_runs_recorded_once_each(self):
        t = self.tag
        marker = f"PR_HIST_M_{t}"
        with self.step(
            "automation-history.records",
            "A row run, a palette run and a nested run each leave one labeled record",
            expect="the terminal shows the macro's echo three times and the workflow's once",
        ):
            self.require("automation-history.terminal")
            self.ids["macro"] = self.create_macro(f"History macro {t}", [f"echo {marker}\\r"])
            self.author_workflow(
                f"History caller {t}",
                [("send-command", {"step-command": f"echo PR_HIST_W_{t}"}), ("run-automation", {})],
            )
            self.pick_automation(1, self.ids["macro"], f"History macro {t}")
            self.save_workflow()
            self.ids["workflow"] = self.workflow_id(f"History caller {t}")
            mid, wid = self.ids["macro"], self.ids["workflow"]

            before = [r["id"] for r in self._all_runs()]
            # Each run shows the marker twice: the typed command and its output.
            self.play_macro(mid)
            self._played(marker, 2)
            fresh = self._await_records(before, {mid: "manual"})

            before = [r["id"] for r in self._all_runs()]
            self.switch_to_tab(self.ids["tab"])
            mac = sys.platform == "darwin"
            self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
            self.wait(lambda: self.driver.exists("command-palette-input"), what="the palette")
            self.driver.type("command-palette-input", f"History macro {t}")
            item = f"command-palette-item-automation:{mid}"
            self.wait(lambda: self.driver.exists(item), what="the macro in the palette")
            self.driver.click(item)
            self._played(marker, 4)
            fresh += self._await_records(before, {mid: "palette"})

            before = [r["id"] for r in self._all_runs()]
            self.show_automations()
            self.run_workflow(wid)
            self._played(f"PR_HIST_W_{t}", 2)
            self._played(marker, 6)
            fresh += self._await_records(before, {wid: "manual", mid: "run-by-automation"})
            self.runs[:] = fresh

    def test_20_one_panel(self):
        with self.step(
            "automation-history.panel",
            "One history lists macro and workflow runs; rows say name, outcome and time",
            expect="the Automations sidebar's History: the four new runs, newest first, each row "
            "the automation's name in full on its own line, and under it on one line "
            "'Completed' beside a check icon, 'HH:MM' without 'today' (with seconds when two "
            "runs share a minute), how it started ('by you', 'from palette', 'by History "
            "caller …') and the terminal it ran on ('on pr-hist-…', #7246), its 'by' / 'from' "
            "never cut and any cut name showing '…'; the nested "
            "run's ↳ mark after its name, its text starting where its siblings' does; "
            "the nested run opened, showing 'Started by:' the workflow's name as a link to its "
            "run, its steps and the terminal (#6247, #6318, #6326)",
        ):
            self.require("automation-history.records")
            self.open_automation_history()
            self.wait(lambda: self.driver.exists("automation-history-list"), what="the history")
            assert not self.driver.exists("macro-history"), "the old macro history is still shown"
            for run in self.runs:
                rid = run["id"]
                toggle = f"automation-run-toggle-{rid}"
                self.wait(lambda tid=toggle: self.driver.exists(tid), what=f"the row of {rid}")
                text = self.driver.get_text(toggle)
                when = self.driver.get_text(f"automation-run-time-{rid}").strip()
                # The row names its terminal, so twin runs read apart (#7246).
                self.row_times[rid] = when
                # Every row says how it started after its time (#6259, #6318).
                problems = row_problems(
                    text,
                    run["automationName"],
                    run["status"],
                    when,
                    run_target(run),
                    origin=run["origin"],
                    started_by_name=run.get("startedByName") or "",
                    continued_failures=run.get("continuedFailures") or 0,
                )
                # "by" / "from" is never cut at the sidebar's width (#6326).
                problems += tag_prefix_problems(
                    self.driver.measure_element(f"automation-run-tag-prefix-{rid}"),
                    self.driver.measure_element(toggle),
                )
                outcome_id = f"automation-run-outcome-{rid}"
                shown_outcome = (
                    self.driver.get_text(outcome_id) if self.driver.exists(outcome_id) else ""
                )
                problems += outcome_word_problems(
                    shown_outcome, run["status"], run.get("continuedFailures") or 0
                )
                self.evidence(f"{rid} row {' '.join(text.split())!r}: {problems or 'ok'}")
                assert not problems, problems
            for run in self.runs:
                rid = run["id"]
                self.driver.click(f"automation-run-toggle-{rid}")
                origin_id = f"automation-run-origin-{rid}"
                self.wait(lambda oid=origin_id: self.driver.exists(oid), what=f"{rid} details")
                shown = self.driver.get_text(origin_id)
                problems = origin_problems(shown, run["origin"], run.get("startedByName") or "")
                caller_link = f"automation-run-caller-{rid}"
                problems += caller_link_problems(
                    run, self.driver.exists(caller_link), [r["id"] for r in self.runs]
                )
                self.evidence(f"{rid} ({run['origin']}): {shown!r}")
                assert not problems, problems
                target = self.driver.get_text(f"automation-run-target-{rid}").strip()
                assert target, f"{rid} names no terminal"
            nested = next(r for r in self.runs if r["origin"] == "run-by-automation")
            for run in self.runs:
                if run is not nested:
                    self.driver.click(f"automation-run-toggle-{run['id']}")
            self.shot(label="history-opened")

    def test_30_filter(self):
        with self.step(
            "automation-history.filter",
            "The history narrows to one automation, and × shows every run again",
            expect="the Automations sidebar's History filtered to 'History macro …' (the filter "
            "select shows its name, an × beside it), only the macro's three runs listed, each "
            "row read as in the full list: the name, then outcome, the same time and how it "
            "started (#6318)",
        ):
            self.require("automation-history.records")
            mid, wid = self.ids["macro"], self.ids["workflow"]
            self.show_automations()
            self.automation_menu(mid, "history")
            self.wait(lambda: self.driver.exists("automation-history-show-all"), what="the filter")
            listed = [r["id"] for r in self.runs if self.driver.exists(f"automation-run-{r['id']}")]
            problems = filtered_problems(listed, self.runs, mid)
            shown = {
                rid: self.driver.get_text(f"automation-run-time-{rid}").strip() for rid in listed
            }
            problems += time_kept_problems(shown, self.row_times)
            for run in (r for r in self.runs if r["id"] in listed):
                problems += row_problems(
                    self.driver.get_text(f"automation-run-toggle-{run['id']}"),
                    run["automationName"],
                    run["status"],
                    shown[run["id"]],
                    run_target(run),
                    origin=run["origin"],
                    started_by_name=run.get("startedByName") or "",
                )
            self.evidence(f"filtered list {listed}: {problems or 'ok'}")
            assert not problems, problems
            self.shot(label="filtered")
            self.driver.click("automation-history-show-all")
            assert not self.driver.exists("workflow-history"), "the old workflow history is shown"
            for run in self.runs:
                row = f"automation-run-{run['id']}"
                self.wait(lambda tid=row: self.driver.exists(tid), what=f"{row} unfiltered")
            assert any(r["automationId"] == wid for r in self.runs)

    def test_40_clear_one_automation(self):
        with self.step(
            "automation-history.clear",
            "Clearing the filtered history asks first and removes only that automation's runs",
            expect="a danger confirmation 'Clear 3 runs of \"History macro …\"?' with only "
            "Cancel and a filled red 'Clear 3 runs', nothing wider; the header action reads "
            "'Clear runs…' (#6247, #6318)",
            screenshot=False,
        ):
            self.require("automation-history.filter")
            mid, wid = self.ids["macro"], self.ids["workflow"]
            self.open_automation_history()
            if not self.driver.exists("automation-history-show-all"):
                self.automation_menu(mid, "history")
            self.wait(lambda: self.driver.exists("automation-history-show-all"), what="the filter")
            # The clear sits in the History header's "…" (#8180).
            self.reveal_toolbar_action(
                "automation-history-clear", overflow="automation-history-header-overflow"
            )
            label = self.driver.get_text("automation-history-clear").strip()
            assert label.startswith("Clear"), f"the clear action has no label: {label!r}"
            before = len(self._all_runs())
            self.driver.click("automation-history-clear")
            self.wait(
                lambda: self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the confirmation",
            )
            count = sum(1 for r in self._all_runs() if r.get("automationId") == mid)
            problems = clear_confirm_problems(
                self.driver.get_text("automation-history-clear-confirm-confirm"),
                self.driver.exists("automation-history-clear-confirm-alternate"),
                count,
            )
            self.evidence(f"confirmation for {count} runs: {problems or 'ok'}")
            assert not problems, problems
            self.shot(label="confirm")
            self.driver.click("automation-history-clear-confirm-cancel")
            self.wait(
                lambda: not self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the confirmation to close",
            )
            assert len(self._all_runs()) == before, "canceling the confirmation cleared runs"
            self.invoke_toolbar_action(
                "automation-history-clear", overflow="automation-history-header-overflow"
            )
            self.wait(
                lambda: self.driver.exists("automation-history-clear-confirm-confirm"),
                what="the confirmation",
            )
            self.driver.click("automation-history-clear-confirm-confirm")
            self.wait(
                lambda: not any(r.get("automationId") == mid for r in self._all_runs()),
                what="the macro's runs to clear",
            )
            left = [r["id"] for r in self._all_runs() if r.get("automationId") == wid]
            self.evidence(f"{before} runs before, {len(self._all_runs())} after; workflow {left}")
            assert left, "clearing the macro's history also cleared the workflow's run"
            self.wait(lambda: self.driver.exists("automation-history-empty"), what="empty state")
            self.driver.click("automation-history-show-all")
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
