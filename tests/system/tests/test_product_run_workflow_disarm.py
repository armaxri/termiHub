"""Product run: disarm a trigger-armed workflow from its row (#5674).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). An on-output-match workflow bound to a saved local-shell
connection is disarmed from its Automations-sidebar row's "…" menu: the row
shows an "Off" mark at rest (#8110) and its tooltip reads "Triggers off", the
trigger bindings are kept, and printing the pattern does not run it. Switched back on, the same output fires it again.

The class runs in its own fresh profile and needs no sshd: the only target is
a local shell.
"""

from __future__ import annotations

import sys
import time

import pytest

from termihub_harness import (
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
from termihub_harness.product_run.automation_steps import AutomationPhaseUi
from termihub_harness.product_run.ssh_steps import SshPhaseUi

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform.startswith("win"), reason="uses POSIX shell quoting"),
]

#: How long a disarmed trigger is given to (wrongly) fire. The output-match
#: batch window is ~100 ms; this leaves ample room under load.
QUIET_S = 4.0


class TestProductRunWorkflowDisarm(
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
    phase = "Workflow disarm"
    request_timeout = 90.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}

    def _fire(self, tab: str, label: str) -> None:
        """Print the trigger pattern as command output (split, so the echo does not match)."""
        self.switch_to_tab(tab)
        self.driver.terminal_input(f"echo PR_DISARM_FI''RE_{label}_{self.tag}", tab_id=tab)
        self.wait_for_output(f"PR_DISARM_FIRE_{label}_{self.tag}", tab_id=tab, timeout=30.0)

    def test_10_armed_workflow(self):
        t = self.tag
        with self.step(
            "workflow-disarm.armed",
            "An on-output-match workflow on a local shell shows Triggers on and no Off mark",
            expect="#5674: the Automations sidebar; the 'Disarm check' row is one line led by a "
            "lightning icon with no 'Off' mark after its name; its tooltip reads 'Triggers on · "
            "Matching output in <connection>' (#8097, #8110)",
        ):
            local = f"pr-disarm-local-{t}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(local, connect=True)
            self.ids["conn"] = self.require_connection(local)["id"]
            self.ids["tab"] = self.tab_id_of(local)
            self.wait_connected(self.ids["tab"])
            self.evidence(self.echo_round_trip(self.ids["tab"], f"PR_DISARM_READY_{t}"))
            self.author_workflow(f"Disarm check {t}", [
                ("send-command", {"step-command": f"echo PR_DISARM_ANSWER_$((6*7))_{t}"}),
            ])
            self.set_output_match_trigger(self.ids["conn"], "PR_DISARM_FIRE_")
            self.save_workflow()
            wid = self.ids["workflow"] = self.workflow_id(f"Disarm check {t}")
            self.show_automations()
            self.wait(
                lambda: self.automation_triggers_on(wid) is not None, what="the row's triggers"
            )
            marker = self.automation_triggers(wid) or ""
            on = self.automation_triggers_on(wid)
            self.evidence(f"marker {marker!r}, triggers on={on!r}")
            assert marker.startswith("Triggers on · "), f"the marker reads {marker!r}"
            assert on is True, f"a fresh armed workflow's triggers are on={on!r}"
            off_mark = self.automation_off_mark(wid)
            assert off_mark is None, f"an armed row shows an Off mark: {off_mark!r}"

    def test_20_disarm_from_row(self):
        t = self.tag
        with self.step(
            "workflow-disarm.off",
            "Turn triggers off in the row's '…' menu disarms the workflow; the row says 'Off' "
            "at rest, its trigger stays bound and matching output no longer runs it",
            expect="#5674, #8110: the 'Disarm check' row is led by a struck-through lightning "
            "icon and shows a muted 'Off' after its name, readable without hovering; its "
            "tooltip reads 'Triggers off · …', its trigger unchanged; the local terminal "
            "shows PR_DISARM_FIRE_OFF but no PR_DISARM_ANSWER_42 line",
        ):
            self.require("workflow-disarm.armed")
            wid, tab = self.ids["workflow"], self.ids["tab"]
            self.show_automations()
            self.toggle_automation_triggers(wid)
            saved = self.wait(
                lambda: (lambda w: w if w and w.get("triggersEnabled") is False else None)(
                    self.workflow(wid)
                ),
                what="the workflow to be saved disarmed",
            )
            trigger = next(
                (x for x in saved.get("triggers", []) if x.get("kind") == "on-output-match"), None
            )
            self.evidence(f"saved triggersEnabled=False, trigger {trigger}")
            assert trigger and trigger["connectionIds"] == [self.ids["conn"]], (
                f"disarming changed the trigger bindings: {trigger}"
            )
            marker = self.automation_triggers(wid) or ""
            assert marker.startswith("Triggers off · "), f"the disarmed marker reads {marker!r}"
            assert self.automation_triggers_on(wid) is False
            off_mark = self.automation_off_mark(wid)
            self.evidence(f"off mark {off_mark!r}")
            assert off_mark is not None, "a disarmed row shows no Off mark at rest"
            assert off_mark[0] == "Off", f"the Off mark reads {off_mark[0]!r}"
            assert off_mark[1].startswith("Triggers off · "), f"its label is {off_mark[1]!r}"
            self.assert_no_editor_open()
            before = len(self.automation_runs(wid))
            self._fire(tab, "OFF")
            time.sleep(QUIET_S)
            text = self.driver.read_terminal(tab)
            runs = self.automation_runs(wid)
            self.evidence(f"runs {before} -> {len(runs)}; tail {self.terminal_tail(tab)!r}")
            assert f"PR_DISARM_ANSWER_42_{t}" not in text, "a disarmed workflow typed its answer"
            assert len(runs) == before, f"a disarmed workflow recorded a run: {runs[:1]}"

    def test_30_rearm_from_row(self):
        t = self.tag
        with self.step(
            "workflow-disarm.on",
            "Switched back on, the same workflow fires on matching output again",
            expect="#5674, #8110: the 'Disarm check' row is led by a lightning icon again and its "
            "'Off' mark is gone; its tooltip reads 'Triggers on · …'; the "
            "local terminal shows PR_DISARM_FIRE_ON followed by PR_DISARM_ANSWER_42",
        ):
            self.require("workflow-disarm.off")
            wid, tab = self.ids["workflow"], self.ids["tab"]
            self.show_automations()
            self.toggle_automation_triggers(wid)
            self.wait(
                lambda: (lambda w: w is not None and w.get("triggersEnabled", True) is True)(
                    self.workflow(wid)
                ),
                what="the workflow to be saved armed",
            )
            marker = self.automation_triggers(wid) or ""
            assert marker.startswith("Triggers on · "), f"the re-armed marker reads {marker!r}"
            assert self.automation_off_mark(wid) is None, "the re-armed row still shows Off"
            self._fire(tab, "ON")
            self.wait_for_output(f"PR_DISARM_ANSWER_42_{t}", tab_id=tab, timeout=30.0)
            run = self.wait(
                lambda: next(iter(self.automation_runs(wid)), None), what="the triggered run"
            )
            self.evidence(f"run: {run.get('status')} origin={run.get('origin')}")
            assert run.get("origin") == "on-output-match", run

    def assert_no_editor_open(self) -> None:
        """Turning the triggers off must not open the workflow editor."""
        assert not self.driver.exists("automation-editor-dialog"), "switching the triggers opened the editor"
