"""Product run, phase: automations — macros, workflows, triggers, schedules (#5536).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Every check is a recorded step with a window capture and an
``expect`` line for the UI review.

Two run targets: a saved local-shell connection (the run's scratch profile
``HOME``) and an SSH session on the run's own native sshd (key auth; its
sessions get the fixture's scratch ``HOME``). The macro echoes ``$HOME``, so the
grade proves on which host each run played, not only that text appeared.

Steps (in order): macro create, edit, play on the local shell, play on SSH;
workflow create (send-command, wait, a delayed output, wait-for-output,
send-command), edit, run on both terminals at once ("Run on…"); an
on-output-match trigger fired by real terminal output; macro and workflow run
history (the one Automation history, #5818); workflow rows showing name and armed state, with trigger and target in
the tooltip (#5635, #5757); the
command palette; a 1-minute schedule that fires on the local
connection (Settings -> Schedules), then is switched off.
"""

from __future__ import annotations

import re
import sys
import time
from datetime import datetime

import pytest

from termihub_harness import (
    SSH_HOST,
    ConnectionsUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    WorkflowUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.automation_history import origin_label
from termihub_harness.product_run.automation_schedules import schedule_row_problems
from termihub_harness.product_run.automation_steps import AutomationPhaseUi
from termihub_harness.product_run.grades import row_leftover_text
from termihub_harness.product_run.ssh_steps import SshPhaseUi
from termihub_harness.ui.automation_sidebar import EDITOR

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only"),
]

#: The wait step's delay after the edit, and the shell's own delay before the
#: line the wait-for-output step waits on.
WAIT_MS = 1200
SHELL_SLEEP_S = 1
#: A 1-minute schedule fires within a minute plus a 15 s tick; allow load.
SCHEDULE_BUDGET = 150.0


def _ts(value: str) -> float:
    text = re.sub(r"\.(\d{6})\d+", r".\1", value.strip().replace("Z", "+00:00"))
    return datetime.fromisoformat(text).timestamp()


def _count(text: str, needle: str) -> int:
    return sum(1 for line in text.splitlines() if line.strip() == needle)


class TestProductRunAutomations(
    ProductRunUi,
    SshPhaseUi,
    AutomationPhaseUi,
    WorkflowUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SystemTest,
):
    phase = "Automations"
    request_timeout = 90.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}
    tabs: dict[str, str] = {}

    # ── targets ──────────────────────────────────────────────────────────────
    def test_00_targets(self):
        with self.step(
            "automations.targets",
            "Run targets: a saved local-shell connection and an SSH session on the run's sshd",
            expect="two terminal tabs: a local shell and an SSH session, both at a prompt",
        ):
            local = f"pr-auto-local-{self.tag}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(local, connect=True)
            self.ids["local_conn"] = self.require_connection(local)["id"]
            self.tabs["local"] = self.tab_id_of(local)
            self.wait_connected(self.tabs["local"])
            self.evidence(self.echo_round_trip(self.tabs["local"], f"PR_AUTO_LOCAL_{self.tag}"))
            native = self.need_native()
            ssh = f"pr-auto-ssh-{self.tag}"
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                ssh, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), connect=True,
            )
            self.accept_all_hostkeys(timeout=15.0)
            self.tabs["ssh"] = self.tab_id_of(ssh)
            self.wait_connected(self.tabs["ssh"])
            self.evidence(self.echo_round_trip(self.tabs["ssh"], f"PR_AUTO_SSH_{self.tag}"))
            self.evidence(f"local tab {self.tabs['local']}, ssh tab {self.tabs['ssh']}")

    # ── macros ───────────────────────────────────────────────────────────────
    def _macro_steps(self) -> list[str]:
        t = self.tag
        return [f"echo PR_MACRO_1_{t}\\r", "echo PR_MACRO_HOME=$HOME\\r", f"echo PR_MACRO_3_{t}\\r"]

    def _played(self, tab_id: str, marker: str, before: int) -> str:
        self.wait(
            lambda: _count(self.driver.read_terminal(tab_id), marker) > before,
            timeout=30.0, what=f"{marker} in tab {tab_id}",
        )
        text = self.driver.read_terminal(tab_id)
        homes = [ln.strip() for ln in text.splitlines() if ln.strip().startswith("PR_MACRO_HOME=/")]
        return homes[-1] if homes else ""

    def test_10_macro(self):
        t = self.tag
        name = f"Release check {t}"
        with self.step(
            "automations.macro.create",
            "A three-step macro is saved from the Automations sidebar",
            expect="the Automations sidebar with the new macro row, its name first",
        ):
            self.ids["macro"] = self.create_macro(name, self._macro_steps())
            steps = [s.get("data") for s in (self.macro(self.ids["macro"]) or {}).get("steps", [])]
            self.evidence(f"saved steps: {steps}")
            assert len(steps) == 3, f"saved {len(steps)} steps, not 3"
        with self.step(
            "automations.macro.edit",
            "Editing the macro's first step saves the new text",
            expect="the Automations sidebar after the edit, the macro row unchanged in place",
        ):
            self.require("automations.macro.create")
            self.edit_macro_step(self.ids["macro"], 0, f"echo PR_MACRO_EDITED_{t}\\r")
            first = self.wait(
                lambda: (lambda m: m and m["steps"][0]["data"])(self.macro(self.ids["macro"])),
                what="the edited macro",
            )
            self.evidence(f"step 1 is now {first!r}")
            assert f"PR_MACRO_EDITED_{t}" in first, f"the edit did not save: {first!r}"
        for target in ("local", "ssh"):
            with self.step(
                f"automations.macro.play.{target}",
                f"Play runs every macro step in the {target} terminal, in order",
                expect=f"the {target} terminal showing PR_MACRO_EDITED, PR_MACRO_HOME and "
                "PR_MACRO_3 lines",
            ):
                self.require("automations.macro.edit", "automations.targets")
                tab = self.tabs[target]
                self.switch_to_tab(tab)
                before = _count(self.driver.read_terminal(tab), f"PR_MACRO_3_{t}")
                self.play_macro(self.ids["macro"])
                home = self._played(tab, f"PR_MACRO_3_{t}", before)
                text = self.driver.read_terminal(tab)
                order = [text.rfind(f"PR_MACRO_EDITED_{t}\n"), text.rfind("PR_MACRO_HOME="),
                         text.rfind(f"PR_MACRO_3_{t}\n")]
                self.evidence(f"{home}; positions {order}")
                assert -1 not in order and order == sorted(order), "steps ran out of order"
                want = str(self.hosts.native.session_home if target == "ssh" else self.profile_home)
                assert home == f"PR_MACRO_HOME={want}", f"played on the wrong host: {home!r}"

    # ── workflows ────────────────────────────────────────────────────────────
    def test_20_workflow(self):
        t = self.tag
        name = f"Deploy smoke {t}"
        with self.step(
            "automations.workflow.create",
            "A workflow with a wait and a wait-for-output step is saved",
            expect="the Automations sidebar listing the new workflow by name",
        ):
            self.author_workflow(name, [
                ("send-command", {"step-command": f"echo PR_WF_START_{t}"}),
                ("wait", {"step-delay": 0.5}),
                ("send-command", {"step-command": f"sleep {SHELL_SLEEP_S}; echo PR_WF_READY_$((40+2))_{t}"}),
                ("wait-for-output", {"wfo-pattern": f"PR_WF_READY_42_{t}", "wfo-timeout": 20}),
                ("send-command", {"step-command": f"echo PR_WF_DONE_{t}"}),
            ])
            self.shot(label="editor")
            self.save_workflow()
            self.ids["workflow"] = self.workflow_id(name)
            kinds = [s.get("kind") for s in self.workflow(self.ids["workflow"])["steps"]]
            self.evidence(f"saved step kinds: {kinds}")
            assert kinds == ["send-command", "wait", "send-command", "wait-for-output",
                             "send-command"], kinds
        with self.step(
            "automations.workflow.edit",
            "Editing the wait step's delay saves the new value",
            expect="the Automations sidebar after the edit; the edited workflow's row is tinted "
            "with an accent bar on its leading edge (#5687, it fades after about 3 s)",
        ):
            self.require("automations.workflow.create")
            self.edit_workflow(self.ids["workflow"], {"automation-editor-step-delay-1": WAIT_MS / 1000})
            delay = self.wait(
                lambda: (lambda w: w and w["steps"][1].get("delayMs"))(self.workflow(self.ids["workflow"])),
                what="the edited workflow",
            )
            self.evidence(f"wait step delayMs = {delay}")
            assert delay == WAIT_MS, f"the delay is {delay}, not {WAIT_MS}"
        with self.step(
            "automations.workflow.run-on",
            "Run on… both terminals: each runs every step, waits, and records a completed run",
            expect="the Automations sidebar with two completed runs in History; both terminals "
            "show START, READY_42 and DONE",
        ):
            self.require("automations.workflow.edit", "automations.targets")
            wid = self.ids["workflow"]
            before = len(self.automation_runs(wid))
            self.run_automation_on(wid, [self.tabs["local"], self.tabs["ssh"]])
            runs = self.wait(
                lambda: (lambda r: r if len(r) >= before + 2 else None)(self.automation_runs(wid)),
                timeout=60.0, what="two finished workflow runs",
            )
            for run in runs[-2:] if len(runs) >= 2 else runs:
                took = _ts(run["endedAt"]) - _ts(run["startedAt"])
                self.evidence(f"run on {run.get('tabId')}: {run['status']} "
                              f"{run['stepsCompleted']}/{run['total']} in {took:.1f}s")
            fresh = sorted(runs, key=lambda r: r["startedAt"])[-2:]
            assert {r.get("tabId") for r in fresh} == {self.tabs["local"], self.tabs["ssh"]}, fresh
            for run in fresh:
                assert run["status"] == "completed", run
                took = _ts(run["endedAt"]) - _ts(run["startedAt"])
                assert took >= (WAIT_MS / 1000 + SHELL_SLEEP_S) * 0.9, (
                    f"the run took {took:.1f}s; the wait and wait-for-output did not wait"
                )
            for target, tab in self.tabs.items():
                text = self.driver.read_terminal(tab)
                spots = [text.rfind(f"PR_WF_START_{t}\n"), text.rfind(f"PR_WF_READY_42_{t}"),
                         text.rfind(f"PR_WF_DONE_{t}\n")]
                self.evidence(f"{target}: positions {spots}")
                assert -1 not in spots and spots == sorted(spots), f"{target}: steps out of order"
            self.show_automations()

    def test_30_output_match_trigger(self):
        t = self.tag
        name = f"Answer on match {t}"
        with self.step(
            "automations.trigger.output-match",
            "An on-output-match workflow fires when the local terminal prints its pattern",
            expect="the local terminal with PR_TRIGGER_FIRE followed by the workflow's "
            "PR_TRIGGER_ANSWER_42 line",
        ):
            self.require("automations.targets")
            self.author_workflow(name, [
                ("send-command", {"step-command": f"echo PR_TRIGGER_ANSWER_$((6*7))_{t}"}),
            ])
            self.set_output_match_trigger(self.ids["local_conn"], f"PR_TRIGGER_FIRE_{t}")
            self.shot(label="trigger-editor")
            self.save_workflow()
            wid = self.workflow_id(name)
            trigger = next((x for x in self.workflow(wid).get("triggers", [])
                            if x.get("kind") == "on-output-match"), None)
            self.evidence(f"saved trigger: {trigger}")
            assert trigger and trigger["connectionIds"] == [self.ids["local_conn"]], trigger
            tab = self.tabs["local"]
            self.switch_to_tab(tab)
            # Split so only the command's output (not its echo) matches.
            self.driver.terminal_input(f"echo PR_TRIGGER_FI''RE_{t}", tab_id=tab)
            self.wait_for_output(f"PR_TRIGGER_ANSWER_42_{t}", tab_id=tab, timeout=30.0)
            run = self.wait(lambda: next(iter(self.automation_runs(wid)), None), what="the triggered run")
            self.evidence(f"run: {run['status']} origin={run.get('origin')} tab={run.get('tabId')}")
            assert run.get("origin") == "on-output-match", run
            assert run.get("tabId") == tab, run

    # ── history + palette ────────────────────────────────────────────────────
    def test_40_history(self):
        with self.step(
            "automations.history",
            "The one automation history lists the macro's and the workflows' runs",
            expect="the Automations sidebar with the History narrowed to one automation: its "
            "completed runs, each row the name, a green dot and the time; then every "
            "automation's runs (#5818)",
            screenshot=False,
        ):
            self.require("automations.macro.play.local")
            runs = self.automation_runs(self.ids["macro"])
            self.evidence("macro runs: " + "; ".join(
                f"{r['status']} {r.get('origin')} {r.get('targetLabels')}" for r in runs))
            assert len(runs) >= 2 and all(r["status"] == "completed" for r in runs), runs
            self.show_automations()
            self.automation_menu(self.ids['macro'], "history")
            self.wait(lambda: self.driver.exists("automation-history-list"), what="the history")
            shown = self.driver.get_text("automation-history-list")
            # The filter names the automation; its rows may name it too, or be
            # titled by their terminal instead (#6183, automations-3).
            filtered = self.driver.get_attribute("automation-history-show-all", "aria-label") or ""
            self.evidence(f"macro history text: {shown[:200]!r}; filter {filtered!r}")
            assert "Release check" in shown + filtered, "the history does not name the macro"
            self.shot(label="filtered")
            self.driver.click("automation-history-show-all")
            self.wait(
                lambda: not self.driver.exists("automation-history-show-all"),
                what="the filter to clear",
            )
            shown = self.driver.get_text("automation-history-list")
            self.evidence(f"whole history text: {shown[:200]!r}")
            assert "Deploy smoke" in shown and "Answer on match" in shown, shown  # unbound: the names this step gave its automations
            self.shot(label="all")

    def test_45_workflow_rows(self):
        """Workflow rows show the name and armed state; trigger and target in the tooltip.

        #5635 put the trigger and target on the row; #5757 moved them to the
        row's tooltip (rows show names, not settings). History rows still name
        the terminal each run went to.
        """
        t = self.tag
        with self.step(
            "automations.workflow.rows",
            "Workflow rows show names and the armed state; trigger and target are in the "
            "tooltip; history names each run's terminal",
            expect="the Automations sidebar: 'Deploy smoke' and 'Answer on match' show only an "
            "icon and their names, one line each (#8097), 'Triggers on · …' in the tooltip; "
            "the two Deploy smoke "
            "history rows name different terminals (#5635, #5757)",
        ):
            self.require("automations.workflow.run-on", "automations.trigger.output-match")
            self.open_automation_history()
            manual = self.ids["workflow"]
            armed = self.workflow_id(f"Answer on match {t}")
            self.wait(lambda: self.automation_triggers_on(armed) is True,
                      what="the armed workflow's triggers")
            for wid in (manual, armed):
                row = f"automation-item-{wid}"
                data = self.workflow(wid) or {}
                text = self.row_text(row)
                tip = self.row_tooltip(row)
                # One line: the name only; the description is the tooltip's (#8097).
                left = row_leftover_text(text, [data.get("name", "")])
                self.evidence(f"{data.get('name')!r}: row {text!r}; tooltip {tip!r}")
                assert left == "", f"settings text on the workflow row: {left!r}"
            manual_tip = self.row_tooltip(f"automation-item-{manual}")
            armed_tip = self.row_tooltip(f"automation-item-{armed}")
            assert "Manual" in manual_tip.split("\n"), f"manual workflow tooltip: {manual_tip!r}"
            assert self.automation_triggers_on(manual) is None, "a manual workflow is marked armed"
            armed_line = self.automation_triggers(armed) or ""
            assert armed_line.startswith("Triggers on · "), f"trigger missing: {armed_tip!r}"
            assert f"pr-auto-local-{t}" in armed_tip, f"watched connection missing: {armed_tip!r}"  # unbound: the name this step gave its connection
            assert "step" not in armed_tip.lower(), f"step count in the tooltip: {armed_tip!r}"
            fresh = sorted(self.automation_runs(manual), key=lambda r: r["startedAt"])[-2:]
            targets = []
            for run in fresh:
                # The terminal is in the run's details, behind the row (#5818).
                toggle = f"automation-run-toggle-{run['id']}"
                self.wait(lambda tid=toggle: self.driver.exists(tid), what=f"{toggle}")
                if self.driver.get_attribute(toggle, "aria-expanded") != "true":
                    self.driver.click(toggle)
                testid = f"automation-run-target-{run['id']}"
                self.wait(lambda tid=testid: self.driver.exists(tid), what=f"{testid}")
                targets.append(self.driver.get_text(testid).strip())
                self.driver.click(toggle)
            self.evidence(f"history targets: {targets}; labels {[r.get('targetLabel') for r in fresh]}")
            assert len(targets) == 2 and all(targets), f"history rows do not name a target: {targets}"
            assert targets[0] != targets[1], f"both runs show the same target: {targets}"

    def test_50_palette(self):
        t = self.tag
        with self.step(
            "automations.palette",
            "The command palette finds the macro by name and plays it",
            expect="the local terminal after the palette closed, with one more PR_MACRO_3 line",
        ):
            self.require("automations.macro.edit", "automations.targets")
            tab = self.tabs["local"]
            self.switch_to_tab(tab)
            before = _count(self.driver.read_terminal(tab), f"PR_MACRO_3_{t}")
            mac = sys.platform == "darwin"
            self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
            self.wait(lambda: self.driver.exists("command-palette-input"), what="the palette")
            self.driver.type("command-palette-input", "Release check")
            item = f"command-palette-item-automation:{self.ids['macro']}"
            self.wait(lambda: self.driver.exists(item), what="the macro in the palette")
            self.shot(label="palette")
            self.driver.click(item)
            self._played(tab, f"PR_MACRO_3_{t}", before)
            origins = [r.get("origin") for r in self.automation_runs(self.ids["macro"])]
            self.evidence(f"run origins: {origins}")
            assert "palette" in origins, "the palette run was not recorded as a palette run"
        if self.driver.exists("command-palette-input"):
            self.driver.press_key("Escape", "command-palette-input")

    # ── schedule ─────────────────────────────────────────────────────────────
    def test_60_schedule(self):
        t = self.tag
        with self.step(
            "automations.schedule",
            "A 1-minute schedule plays the macro on the local connection by itself",
            expect="the Schedules list with the schedule switched off after its run: one line, "
            "a struck calendar icon, its name and a muted 'Off', as a connection row; the rule, "
            "the automation, the connection and 'Last run completed (today …)' are its tooltip, "
            "and the switch and … show on hover (#6024, #8114)",
            screenshot=False,
        ):
            self.require("automations.macro.edit", "automations.targets")
            sid = self.schedule_automation(self.ids["macro"], f"Macro check {t}", self.ids["local_conn"])
            self.ids["schedule"] = sid
            tab = self.tabs["local"]
            before = _count(self.driver.read_terminal(tab), f"PR_MACRO_3_{t}")
            started = time.monotonic()
            self.set_schedule_enabled(sid, True)
            self.shot(label="enabled")
            self._grade_schedule_row(sid, enabled=True)
            try:
                attempt = self.wait(
                    lambda: next(iter((self.schedule(sid) or {}).get("history") or []), None),
                    timeout=SCHEDULE_BUDGET, interval=2.0, what="the schedule's first run",
                )
                self.evidence(f"fired after {time.monotonic() - started:.0f}s: {attempt}")
                self._played(tab, f"PR_MACRO_3_{t}", before)
                assert attempt.get("outcome") == "completed", attempt
                origins = [r.get("origin") for r in self.automation_runs(self.ids["macro"])]
                assert "scheduled" in origins, f"no scheduled macro run recorded: {origins}"
            finally:
                self.set_schedule_enabled(sid, False)
            self.shot(label="off")
            self._grade_schedule_row(sid, enabled=False)

    def _grade_schedule_row(self, sid: str, *, enabled: bool) -> None:
        """Grade a schedule row (#6024, #8114): when, what, where, how it went.

        The row is the shared one-line tree row: what it says beyond its name is
        its tooltip, and its switch and "…" menu are there, revealed on hover.
        """
        row_id = f"schedule-item-{sid}"
        texts = self.schedule_row_texts(sid)
        self.evidence(f"row (enabled={enabled}) {texts}")
        problems = schedule_row_problems(
            texts,
            {**(self.schedule(sid) or {}), "enabled": enabled},
            automation_name=(self.macro(self.ids["macro"]) or {}).get("name", ""),
            targets=f"pr-auto-local-{self.tag}",
        )
        assert not problems, problems
        wrapper = self.driver.get_attribute(f"schedule-row-{sid}", "class") or ""
        assert "tree-list-row" in wrapper, f"not the shared row: {wrapper}"
        for control in (f"schedule-enable-{sid}", f"schedule-more-{sid}"):
            assert self.driver.exists(control), f"{control} is not on the row"
        row = self.driver.measure_element(row_id)["rect"]
        name = self.driver.measure_element(f"schedule-name-{sid}")["rect"]
        assert name["y"] >= row["y"] - 1 and name["y"] + name["height"] <= row["y"] + row["height"] + 1, (
            f"the name {name} is not on the row's one line {row}"
        )

    def _settled_opacity(self, testid: str, want: str, timeout: float = 2.0) -> str:
        """``testid``'s computed opacity once its fade has ended (or the last read).

        Row actions fade in and out (``--transition-fast``, #7915), and a forced
        hover runs that transition too, so a read right after the hover changed
        can land mid-fade. Poll until the opacity is ``want`` or the fade
        cannot still be running; the caller grades the value returned.
        """
        deadline = time.monotonic() + timeout
        value = self.driver.get_computed_style("opacity", testid)
        while value != want and time.monotonic() < deadline:
            time.sleep(0.05)
            value = self.driver.get_computed_style("opacity", testid)
        return value

    # ── macro row + history header grade (#5636) ─────────────────────────────
    def test_70_macro_row_actions(self):
        with self.step(
            "automations.macro.row-actions",
            "A macro row offers Play on hover, as Connect on a connection row (#8097), and the "
            "history header labels and separates its actions",
            expect="the Automations sidebar with the macro row pointed at: its Play button after "
            "its name; the History filtered to the macro, the filter select and its × on their own "
            "row below the header, and a labelled 'Clear runs…' action in the header "
            "(#5636, #5818, #6247)",
            screenshot=False,
        ):
            self.require("automations.macro.create")
            mid = self.ids["macro"]
            self.show_automations()
            self.driver.force_hover(None)
            rest = self._settled_opacity(f"automation-start-{mid}", "0")
            classes = (self.driver.get_attribute(f"automation-row-{mid}", "class") or "").split()
            selected = "ui-row--selected" in classes
            self.evidence(f"Play at rest: opacity {rest}; row selected: {selected}")
            # The selected row shows its actions by the shared reveal rule (#7915).
            if not selected:
                assert rest == "0", "Play shows at rest and crowds the name (#8097)"
            self.driver.force_hover(f"automation-item-{mid}")
            try:
                measured = self.driver.measure_element(f"automation-name-{mid}", "text")
                # The shared row lays its actions over the end of the name's box
                # (#7915), so grade against where the name's text ends.
                texts = [i["rect"] for i in measured.get("items") or [] if i.get("visible", True)]
                name = measured["rect"]
                text_end = max((t["x"] + t["width"] for t in texts), default=name["x"] + name["width"])
                play = self.driver.measure_element(f"automation-start-{mid}")["rect"]
                shown = self._settled_opacity(f"automation-start-{mid}", "1")
                self.evidence(
                    f"name {name}, text ends at {text_end}, play {play}, hovered opacity {shown}"
                )
                assert play["width"] > 0 and play["height"] > 0, "the Play button is not laid out"
                assert play["x"] >= text_end - 1, f"Play {play} covers the name's text (ends {text_end})"
                assert shown == "1", "Play does not show on hover"
            finally:
                self.driver.force_hover(None)
            self.shot(label="row")

            self.automation_menu(mid, "history")
            self.wait(
                lambda: self.driver.exists("automation-history-show-all"), what="the macro filter"
            )
            header = self.driver.measure_element("automation-history-header")["rect"]
            chip = self.driver.measure_element("automation-history-show-all")["rect"]
            self.evidence(f"history header {header}, filter clear {chip}")
            assert chip["y"] >= header["y"] + header["height"] - 1, (
                "the filter's clear button sits in the header beside Clear history"
            )
            # The clear sits in the History header's "…" (#8180).
            self.reveal_toolbar_action(
                "automation-history-clear", overflow="automation-history-header-overflow"
            )
            label = self.driver.get_text("automation-history-clear").strip()
            self.evidence(f"clear action text: {label!r}")
            assert label.startswith("Clear"), f"the clear-history action has no label: {label!r}"
            before = len(self.automation_runs(mid))
            self.driver.click("automation-history-clear")
            self.wait(
                lambda: self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the clear-history confirmation",
            )
            self.shot(label="confirm")
            self.driver.click("automation-history-clear-confirm-cancel")
            self.wait(
                lambda: not self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the confirmation to close",
            )
            after = len(self.automation_runs(mid))
            assert after == before, f"cancelling the confirmation cleared runs: {before} -> {after}"
            self.driver.click("automation-history-show-all")

    # ── automation editor layout ─────────────────────────────────────────────
    def test_80_automation_editor_layout(self):
        with self.step(
            "automations.workflow.editor-layout",
            "The automation editor fits 800x600 with one scroll container and its steps in view",
            expect="the Edit automation dialog at 800x600: Name beside Description, then the "
            "five steps as one-line summaries, all above the Cancel / Save and run / Save "
            "footer; a single scrollbar (#5637)",
            expect_testid=EDITOR,
        ):
            self.require("automations.workflow.create")
            self.driver.resize_window(800, 600)
            try:
                self.edit_automation(self.ids["workflow"])
                self._grade_editor_layout()
                # The step's capture, at 800x600 with the editor open: the
                # cancel below closes it (#5857).
                self.shot()
                self.cancel_clean_editor()
            finally:
                self.driver.resize_window(1280, 800)

    def _grade_editor_layout(self) -> None:
        """Grade the editor's layout at 800x600 (#5637).

        No element inside the dialog body scrolls on its own; Name and Description
        share a line; collapsed steps are one line; all five step rows sit above
        the footer without scrolling.
        """
        dialog = self.driver.measure_element(EDITOR)["rect"]
        self.evidence(f"dialog {dialog}")
        assert dialog["y"] >= 0 and dialog["y"] + dialog["height"] <= 600 + 1, (
            f"the dialog {dialog} does not fit 800x600"
        )
        for nested in ("automation-editor-steps", "automation-editor-form"):
            overflow = self.driver.get_computed_style("overflow-y", nested)
            box = self.driver.measure_element(nested)
            self.evidence(f"{nested}: overflow-y {overflow}, scroll {box['scrollHeight']} "
                          f"/ client {box['clientHeight']}")
            assert overflow == "visible", f"{nested} is its own scroll container ({overflow})"
            assert box["scrollHeight"] <= box["clientHeight"] + 1, f"{nested} clips its content"
        name = self.driver.measure_element("automation-editor-name")["rect"]
        description = self.driver.measure_element("automation-editor-description")["rect"]
        self.evidence(f"Name {name}; Description {description}")
        assert abs(name["y"] - description["y"]) <= 1, "Name and Description are not on one line"
        assert description["x"] >= name["x"] + name["width"] + 8, "Description touches Name"
        save = self.driver.measure_element("automation-editor-save")["rect"]
        index = 0
        while self.driver.exists(f"automation-editor-step-{index}"):
            row = self.driver.measure_element(f"automation-editor-step-{index}")["rect"]
            assert row["height"] <= 48, f"collapsed step {index} is {row['height']:.0f}px tall"
            assert row["y"] + row["height"] <= save["y"] - 8, (
                f"step {index} {row} is below the fold (Save at {save})"
            )
            index += 1
        self.evidence(f"{index} collapsed step rows, each <= 48px and above the footer")
        assert index == 5, f"expected the five authored steps, found {index}"

    # ── macro row hints, preview and history polish (#5680) ──────────────────
    def test_90_macro_row_polish(self):
        with self.step(
            "automations.macro.row-polish",
            "A macro row shows its name; what it types and its last run are in the tooltip; "
            "the toolbar and history read cleanly",
            expect="the Automations sidebar at rest: the macro row shows only its name and Play (no "
            "'echo …' preview, no 'Last run' line, no step count); the toolbar reads 'New' and "
            "'Record'; each History row is one line, and an opened row "
            "reads 'You' / 'Schedule' in sentence case (#5680, #5818)",
        ):
            self.require("automations.macro.edit")
            mid = self.ids["macro"]
            self.show_automations()
            self.driver.force_hover(None)
            self._grade_macro_row_polish(mid)
            self._grade_macro_history_polish(mid)

    def _grade_macro_row_polish(self, mid: str) -> None:
        """Grade the macro row and toolbar (#5680, #5757).

        The row shows the name (and the description when set) only: what the
        macro types and where it last ran are in the row's
        tooltip, not on the row (#5757). The toolbar names its
        actions in text.
        """
        data = self.macro(mid) or {}
        joined = "".join(s.get("data", "") for s in data.get("steps", []))
        lines = [ln for ln in re.split(r"\r\n|\r|\n", joined) if ln.strip()]
        row_id = f"automation-item-{mid}"
        text = self.row_text(row_id)
        tip = self.row_tooltip(row_id)
        self.evidence(f"row {text!r}; tooltip {tip!r}; first input line {lines[:1]!r}")
        left = row_leftover_text(text, [data.get("name", ""), data.get("description") or ""])
        assert left == "", f"settings text on the macro row: {left!r}"
        assert not self.driver.exists(f"macro-preview-{mid}"), "the step preview is on the row"
        assert not self.driver.exists(f"macro-last-run-{mid}"), "the last-run line is on the row"
        assert lines and lines[0][:80].rstrip() in tip, f"the tooltip lacks {lines[:1]!r}: {tip!r}"
        # Keys are named as the editor's chips name them (#6226), never as a glyph.
        glyphs = [g for g in ("⏎", "⌃", "⇥", "⎋") if g in tip]
        assert not glyphs, f"the tooltip writes a key as {glyphs}: {tip!r}"
        self.wait(lambda: "Last run:" in self.row_tooltip(row_id), what="the tooltip's last run")
        tip = self.row_tooltip(row_id)
        assert re.search(r"Last run: .+ on (pr-auto-|\d+ terminals)", tip), (
            f"the tooltip names no terminal: {tip!r}"
        )

        # Every toolbar action is named in text.
        new = self.driver.get_text("automation-new-btn").strip()
        record = (
            self.driver.get_text("automation-record-btn").strip()
            if self.driver.exists("automation-record-btn")
            else None
        )
        self.evidence(f"New text {new!r}; Record text {record!r}")
        assert new == "New", f"the primary action is not a text 'New': {new!r}"
        assert record in (None, "Record"), f"the record action reads {record!r}"
        self.shot(label="row")

    def _grade_macro_history_polish(self, mid: str) -> None:
        """Grade the history rows (one line) and their origin labels (#5818)."""
        runs = self.automation_runs(mid)
        assert runs, "no macro runs recorded to grade the history with"
        # The History section may be folded (it is unless an earlier step opened it).
        self.open_automation_history()
        self.wait(lambda: self.driver.exists("automation-history-list"), what="the history")
        graded = 0
        for run in runs[:5]:
            toggle = f"automation-run-toggle-{run['id']}"
            if not self.driver.exists(toggle):
                continue
            wrap = self.driver.get_computed_style("white-space", f"automation-run-time-{run['id']}")
            self.driver.click(toggle)
            origin_id = f"automation-run-origin-{run['id']}"
            self.wait(lambda oid=origin_id: self.driver.exists(oid), what=f"{origin_id}")
            shown = self.driver.get_text(origin_id).strip()
            self.driver.click(toggle)
            want = origin_label(run.get("origin", ""), run.get("startedByName") or "") or ""
            self.evidence(f"{origin_id}: {shown!r} (time white-space {wrap}; "
                          f"origin {run.get('origin')})")
            assert want and shown.startswith(want), f"origin label: {shown!r}, want {want!r}"
            assert wrap == "nowrap", f"the history row's time wraps ({wrap})"
            graded += 1
        assert graded, "no history row rendered"
        self.shot(label="history")

    # ── workflow history clear confirmation (#5719) ──────────────────────────
    def test_95_workflow_history_clear_confirm(self):
        with self.step(
            "automations.workflow.history-clear",
            "Clearing the automation history asks first",
            expect="the Automations sidebar with a danger confirmation open: 'Clear all N runs?' "
            "with 'This removes N runs of every automation. It cannot be undone.' and a red "
            "'Clear all N runs' button; the History header's … menu holds 'Clear history…' "
            "(#5719, #5818, #6247, #6318)",
            screenshot=False,
        ):
            self.require("automations.workflow.run-on")
            self.open_automation_history()
            self.wait(
                lambda: self.driver.exists("automation-history-list"), what="the history"
            )
            # The clear sits in the History header's "…" (#8180).
            self.reveal_toolbar_action(
                "automation-history-clear", overflow="automation-history-header-overflow"
            )
            label = self.driver.get_text("automation-history-clear").strip()
            self.evidence(f"clear action text: {label!r}")
            assert label.startswith("Clear"), f"the clear-history action has no label: {label!r}"
            before = len(self._state_list("automationRuns"))
            assert before, "no workflow runs recorded to protect"
            self.driver.click("automation-history-clear")
            self.wait(
                lambda: self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the clear-history confirmation",
            )
            self.shot(label="confirm")
            self.driver.click("automation-history-clear-confirm-cancel")
            self.wait(
                lambda: not self.driver.exists("automation-history-clear-confirm-cancel"),
                what="the confirmation to close",
            )
            after = len(self._state_list("automationRuns"))
            self.evidence(f"workflow runs before {before}, after cancel {after}")
            assert after == before, f"cancelling the confirmation cleared runs: {before} -> {after}"
            assert self.driver.exists("automation-history-list"), "the history list disappeared"

    # ── the row saved from the editor is marked briefly (#5687) ──────────────
    def test_96_workflow_edited_row_marked(self):
        with self.step(
            "automations.workflow.edited-row",
            "Saving an edited workflow marks its row briefly so the change is easy to find",
            expect="the Automations sidebar right after a save: the edited workflow's row has "
            "a faint accent wash (the one just-saved mark, #7954), the other rows do not; "
            "the row's name and description stay readable (#5687)",
            screenshot=False,
        ):
            self.require("automations.workflow.edit")
            wid = self.ids["workflow"]
            # The just-saved mark and its tint sit on the row's wrapper (#7905, #7954).
            row = f"automation-row-{wid}"
            self.edit_workflow(wid, {"automation-editor-description": f"edited {self.tag}"})
            marked = self.driver.get_attribute(row, "data-just-saved")
            background = self.driver.get_computed_style("background-color", row)
            # The one just-saved mark (#7954) is an accent wash painted as a
            # background image over the row's own colour.
            wash = self.driver.get_computed_style("background-image", row)
            self.evidence(
                f"{row}: data-just-saved={marked!r}, background {background}, image {wash}"
            )
            assert marked == "true", f"the saved row is not marked: data-just-saved={marked!r}"
            assert background not in ("", "transparent", "rgba(0, 0, 0, 0)") or (
                wash not in ("", "none")
            ), f"the marked row paints no tint: {background}, {wash}"
            self.shot(label="marked")
            box = self.driver.measure_element(row)["rect"]
            pane = self.driver.measure_element("automation-list")["rect"]
            self.evidence(f"row {box}; list {pane}")
            assert box["y"] >= pane["y"] - 1 and box["y"] + box["height"] <= (
                pane["y"] + pane["height"] + 1
            ), f"the saved row {box} is not scrolled into the list's view {pane}"
            self.wait(
                lambda: self.driver.get_attribute(row, "data-just-saved") is None,
                timeout=10.0,
                what="the saved-row mark to clear",
            )
            self.evidence("the mark cleared on its own")
