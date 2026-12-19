"""Product run: one Automations sidebar for macros and workflows (#5818, slice 6).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). It runs with experimental features off:
Automations graduated, except the "Run local process" step.

Steps: the empty view offers Record and New; a typed, a triggered and a
scheduled automation share one list whose rows show names and state, and nothing
says "macro" or "workflow"; every row action of the two old sidebars is in the
row's menu; Run types into the active terminal and Stop ends a run; the list is
searched by name; at the narrowest sidebar the run control and the trigger
switch stay on the name's line; "Run local process" is not offered; Schedules
and History open from their headers; hiding both old views in an older settings
file leaves Automations hidden, hiding one leaves it shown.

The ``test_grade_*`` functions grade fixed readings without an app and run in
the normal lane.
"""

from __future__ import annotations

import sys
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
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.automation_sidebar_grades import (
    KEYSTROKES_ONLY,
    MENU,
    copy_problems,
    list_problems,
    menu_problems,
    migrated_layout_problems,
    row_layout_problems,
    row_text_problems,
    section_split_problems,
    side_by_side_problems,
)
from termihub_harness.product_run.automation_steps import AutomationPhaseUi
from termihub_harness.product_run.ssh_steps import SshPhaseUi

#: The minimum supported window, and the product run's normal one.
NARROW_WINDOW = (800, 600)
NORMAL_WINDOW = (1280, 800)
#: ``SIDEBAR_MIN_WIDTH`` in ``app/src/hooks/useSidebarResize.ts``.
SIDEBAR_MIN_WIDTH = 200
SIDEBAR_HANDLE = "sidebar-resize-handle"
#: How long the run that is stopped would otherwise wait.
WAIT_MS = 60_000


# ── app-free grade tests ──────────────────────────────────────────────────
def _box(x: float, y: float, width: float, height: float) -> dict[str, float]:
    return {"x": x, "y": y, "width": width, "height": height}


def _layout(**over: Any) -> dict[str, Any]:
    good: dict[str, Any] = {
        "sidebar": _box(48, 0, 200, 560),
        "row": _box(48, 96, 200, 22),
        "name": _box(76, 99, 70, 16),
        "runOpacity": "0",
        "moreOpacity": "0",
    }
    good.update(over)
    return good


def test_grade_one_list_passes():
    assert list_problems(["a", "b", "c"], ["a", "c"]) == []


def test_grade_missing_or_doubled_automation_fails():
    assert list_problems(["a", "a"], ["a", "b"]) == ["b is not in the list", "a is listed 2 times"]


@pytest.mark.parametrize("text", ["Search macros", "No workflows yet", "Export all Macros"])
def test_grade_old_copy_fails(text):
    assert copy_problems("the sidebar", text) != []


def test_grade_new_copy_passes():
    assert copy_problems("the sidebar", "Search automations", "New", None) == []


def test_grade_row_text():
    row = "Deploy prep Pull and build Triggers on · Hotkey F8"
    marker = "Triggers on · Hotkey F8"
    assert row_text_problems(row, "Deploy prep", "Pull and build", marker) == []
    assert row_text_problems("Deploy prep\nOn connect · prod", "Deploy prep") == [
        "settings text on the row: 'On connect · prod'"
    ]
    assert any("starts with" in p for p in row_text_problems("3 steps Deploy", "Deploy"))


def test_grade_side_by_side():
    good = {"status": "cancelled", "error": "“Third” was started in this terminal"}
    assert (
        side_by_side_problems(running=["A", "B"], asked=False, stopped=good, stopped_by="Third")
        == []
    )
    # The shape before #6042: the second stopped the first, and nothing said why.
    bad = side_by_side_problems(
        running=["B"], asked=True, stopped={"status": "cancelled"}, stopped_by="Third"
    )
    assert len(bad) == 3, bad


def _split(list_height: float, content: float, section_height: float, row_end: float):
    return section_split_problems(
        listed={
            "rect": _box(48, 120, 260, list_height),
            "clientHeight": list_height,
            "scrollHeight": content,
        },
        section=_box(48, 120 + list_height, 260, section_height),
        first_rows=[_box(48, 124, 260, 50), _box(48, 174, 260, row_end - 174)],
    )


def test_grade_section_split_passes():
    # Half each, and a short list that gives the section the rest (#6115).
    assert _split(215, 600, 215, 300) == []
    assert _split(80, 80, 350, 170) == []


def test_grade_section_split_fails():
    # The review's 1280x800 shape: ~100px for the list, its second row cut.
    problems = _split(100, 600, 500, 300)
    assert any("gets 100px" in p for p in problems), problems
    assert any("row 2 is cut" in p for p in problems), problems


def test_grade_row_layout_passes():
    assert row_layout_problems(_layout()) == []
    # One that cannot run has no Run.
    assert row_layout_problems(_layout(runOpacity=None)) == []


def test_grade_two_line_row_fails():
    # The failing shape (#8097): a trigger line and its switch under the name.
    assert row_layout_problems(_layout(row=_box(48, 96, 200, 52))) == [
        "the row is 52px tall, more than one line"
    ]


def test_grade_actions_at_rest_fail():
    # The failing shape: Run always visible beside every name.
    assert row_layout_problems(_layout(runOpacity="1", moreOpacity="1")) == [
        "the row's run shows at rest",
        "the row's more shows at rest",
    ]


def test_grade_crowded_narrow_row_fails():
    problems = row_layout_problems(_layout(name=_box(60, 100, 10, 16)))
    assert problems == ["the name keeps only 10px"]
    assert row_layout_problems(_layout(name=_box(160, 100, 120, 16))) == [
        "the name runs outside the sidebar"
    ]


def test_grade_menu():
    assert menu_problems(MENU, keystrokes=True) == []
    steps = [e for e in MENU if e not in KEYSTROKES_ONLY]
    assert menu_problems(steps, keystrokes=False) == []
    assert menu_problems([e for e in MENU if e != "schedule"], keystrokes=True) == [
        "the menu lacks 'schedule'"
    ]
    assert menu_problems(MENU, keystrokes=False) == [
        "the menu offers 'use-in-new' to an automation it does not fit"
    ]


@pytest.mark.parametrize(
    "before, after",
    [
        (["macros", "workflows"], ["automations"]),
        (["tunnels", "workflows", "files", "macros"], ["automations", "files"]),
        (["tunnels", "macros", "services", "workflows"], ["services", "automations"]),
        (["macros"], []),
        (["workflows", "services"], []),
        ([], []),
    ],
)
def test_grade_migrated_layout_passes(before, after):
    assert migrated_layout_problems(before, after) == []


def test_grade_migrated_layout_fails():
    assert migrated_layout_problems(["macros", "workflows"], []) != []
    assert migrated_layout_problems(["macros"], ["automations"]) != []
    assert migrated_layout_problems(["macros"], ["macros"]) != []


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="uses POSIX shell quoting")
class TestProductRunAutomationSidebar(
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
    phase = "Automations sidebar"
    request_timeout = 60.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}
    state: dict[str, Any] = {}

    def reset_before_rerun(self) -> None:
        self._restore_layout()

    # ── reads ────────────────────────────────────────────────────────────────
    def _rect(self, testid: str) -> Optional[dict[str, float]]:
        if not self.driver.exists(testid):
            return None
        return self.driver.measure_element(testid)["rect"]

    def _opacity(self, testid: str) -> Optional[str]:
        if not self.driver.exists(testid):
            return None
        return self.driver.get_computed_style("opacity", testid)

    def _measure_row(self, aid: str) -> dict[str, Any]:
        """The row at rest: not pointed at, and not the selected one (#8097).

        The selected row shows its actions by the shared reveal rule (#7915),
        so its actions are not graded at rest.
        """
        self.driver.force_hover(None)
        classes = (self.driver.get_attribute(f"automation-row-{aid}", "class") or "").split()
        selected = "ui-row--selected" in classes
        if selected:
            self.evidence(f"{aid} is the selected row: its actions show by design (#7915)")
        return {
            "sidebar": self.driver.measure_element("sidebar")["rect"],
            "row": self._rect(f"automation-item-{aid}"),
            "name": self._rect(f"automation-name-{aid}"),
            "runOpacity": None if selected else self._opacity(f"automation-start-{aid}"),
            "moreOpacity": None if selected else self._opacity(f"automation-more-{aid}"),
        }

    def _split_problems(self, section: str) -> list[str]:
        """How the list and the open ``section`` share the sidebar (#6115)."""
        listed = self.driver.measure_element("automation-list")
        rows = [
            self.driver.measure_element(f"automation-item-{aid}")["rect"]
            for aid in set(self.ids.values())
            if isinstance(aid, str) and self.driver.exists(f"automation-item-{aid}")
        ]
        # The rows that start in the list as it shows, top first.
        top = listed["rect"]["y"]
        rows = [r for r in rows if r["y"] >= top - 1]
        rows.sort(key=lambda r: r["y"])
        measured = {
            "listed": listed,
            "section": self.driver.measure_element(section)["rect"],
            "first_rows": rows[:2],
        }
        self.evidence(f"{section} open: {measured}")
        return section_split_problems(**measured)

    def _menu_entries(self, aid: str) -> list[str]:
        """The entries of a row's open "…" menu, then close it."""
        self.driver.force_hover(f"automation-item-{aid}")
        self.driver.click(f"automation-more-{aid}")
        self.wait(
            lambda: self.driver.exists(f"automation-menu-edit-{aid}"), what="the row's menu"
        )
        entries = [e for e in MENU if self.driver.exists(f"automation-menu-{e}-{aid}")]
        self.shot(label=f"menu-{aid[:8]}")
        self.driver.press_key("Escape", f"automation-menu-edit-{aid}")
        self.wait(
            lambda: not self.driver.exists(f"automation-menu-edit-{aid}"), what="the menu to close"
        )
        self.driver.force_hover(None)
        return entries

    def _restore_layout(self) -> None:
        self.driver.resize_window(*NORMAL_WINDOW)
        width = self.state.pop("sidebar_width", None)
        current = self.driver.get_state("sidebarWidth")
        if isinstance(width, (int, float)) and isinstance(current, (int, float)):
            self.driver.drag(SIDEBAR_HANDLE, float(width) - float(current))

    # ── steps ────────────────────────────────────────────────────────────────
    def test_00_empty(self):
        with self.step(
            "automation-sidebar.empty",
            "One Automations item opens a view that says what automations are and how to start",
            expect="the Automations sidebar: 'No automations yet' with a Record and a 'New step "
            "by step' button; toolbar New ▾ and Record; closed Schedules and History",
        ):
            self.show_automations()
            present = [t for t in ("activity-bar-macros", "activity-bar-workflows")
                       if self.driver.exists(t)]
            assert not present, f"the old views still show: {present}"
            if self.driver.get_state("automations"):
                pytest.skip("the run already has automations; no empty state")
            text = self.driver.get_text("automation-empty")
            self.evidence(f"empty state {text!r}")
            problems = copy_problems("the empty state", text)
            for button in ("automation-empty-record-btn", "automation-empty-new-btn"):
                if not self.driver.exists(button):
                    problems.append(f"the empty state lacks {button}")
            assert not problems, problems

    def test_10_one_list(self):
        t = self.tag
        with self.step(
            "automation-sidebar.list",
            "A typed, a triggered and a scheduled automation share one list of names and states",
            expect="the Automations sidebar: 'Typed …', 'Scheduled …' and 'Answer …' as one-line "
            "rows of an icon and a name, as Connections (a bolt for 'Answer …', which starts "
            "by itself); no Run, switch or second line at rest (#8097)",
        ):
            name = f"pr-sidebar-{t}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(name)
            self.ids["conn"] = self.require_stable_connection(name)["id"]
            self.connect_connection(name)
            self.ids["tab"] = self.tab_id_of(name)
            self.wait_connected(self.ids["tab"])
            self.ids["typed"] = self.create_macro(f"Typed {t}", [f"echo PR_SIDE_$((40+2))_{t}\\r"])
            self.ids["scheduled"] = self.create_macro(f"Scheduled {t}", ["echo later\\r"])
            self.author_workflow(
                f"Answer {t}",
                [
                    ("send-command", {"step-command": f"echo PR_SIDE_ANSWER_{t}"}),
                    ("wait", {"step-delay": WAIT_MS / 1000}),
                ],
            )
            self.set_output_match_trigger(self.ids["conn"], f"PR_SIDE_NEVER_{t}")
            self.save_workflow()
            self.ids["triggered"] = self.workflow_id(f"Answer {t}")
            self.ids["schedule"] = self.schedule_automation(
                self.ids["scheduled"], f"Side schedule {t}", self.ids["conn"]
            )
            # Saving a schedule opens the section, so its row is in view.
            self.wait(
                lambda: self.driver.exists(f"schedule-item-{self.ids['schedule']}"),
                what="the saved schedule's row",
            )
            self.close_automation_schedules()
            rows = {k: self.ids[k] for k in ("typed", "scheduled", "triggered")}
            stored = {a["id"]: a for a in self.driver.get_state("automations") or []}
            listed = [i for i in stored if self.driver.exists(f"automation-item-{i}")]
            problems = list_problems(listed, list(rows.values()))
            for kind, aid in rows.items():
                if kind == "triggered":
                    marker = self.automation_triggers(aid) or ""
                    if not marker.startswith("Triggers on · Matching output in "):
                        problems.append(f"the trigger sentence reads {marker!r}")
                text = self.row_text(f"automation-item-{aid}")
                self.evidence(f"{kind}: {text!r}; tooltip {self.row_tooltip(f'automation-item-{aid}')!r}")
                problems += row_text_problems(text, stored[aid]["name"])
                problems += copy_problems(kind, self.row_tooltip(f"automation-item-{aid}"))
                problems += row_layout_problems(self._measure_row(aid))
            problems += copy_problems("the sidebar", self.driver.get_text("automation-sidebar"))
            self.shot(label="list")
            assert not problems, problems

    def test_20_every_action(self):
        with self.step(
            "automation-sidebar.actions",
            "A row's menu offers every action the two old sidebars had, as text",
            expect="an automation row with its '…' menu open: Run, Run on…, Schedule…, Recent "
            "runs, Edit…, Duplicate, New automation from this…, Export… and Delete…",
        ):
            self.require("automation-sidebar.list")
            self.show_automations()
            problems = []
            for kind in ("typed", "triggered"):
                entries = self._menu_entries(self.ids[kind])
                self.evidence(f"{kind}: {entries}")
                problems += menu_problems(entries, keystrokes=kind == "typed")
            assert not problems, problems

    def test_30_run_and_stop(self):
        t = self.tag
        with self.step(
            "automation-sidebar.run",
            "Run types into the active terminal; a running row shows Running and stops",
            expect="the terminal with PR_SIDE_42; the 'Answer …' row shows the running mark "
            "(a spinner) after its name, then Run again on hover",
        ):
            self.require("automation-sidebar.list")
            tab, aid = self.ids["tab"], self.ids["triggered"]
            self.switch_to_tab(tab)
            self.run_automation(self.ids["typed"])
            self.wait_for_output(f"PR_SIDE_42_{t}", tab_id=tab, timeout=30.0)
            self.run_automation(aid)
            self.wait(
                lambda: self.driver.exists(f"automation-running-{aid}"), what="the Running marker"
            )
            marker = (self.driver.get_attribute(f"automation-running-{aid}", "aria-label") or "")
            self.shot(label="running")
            self.evidence(f"running marker {marker!r}")
            assert marker.startswith("Running"), marker
            assert not self.driver.exists(f"automation-start-{aid}"), "Run shows while running"
            self.stop_automation(aid)
            self.wait(
                lambda: self.driver.exists(f"automation-start-{aid}"), what="Run after the stop"
            )
            run = self.wait(
                lambda: next(iter(self.automation_runs(aid)), None), what="the stopped run's record"
            )
            assert run.get("status") == "cancelled", run

    def test_35_side_by_side(self):
        t = self.tag
        with self.step(
            "automation-sidebar.side-by-side",
            "Step-by-step runs in two terminals go on side by side; a third in one of them "
            "asks, and the History says what stopped the run there (#6042)",
            expect="two rows Running, one per terminal, without a question; then the "
            "'Run …?' question naming 'Beside …'; its History record reads 'Third … was "
            "started in this terminal'",
        ):
            self.require("automation-sidebar.run")
            name = f"pr-sidebar-2-{t}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(name)
            self.connect_connection(name)
            second = self.tab_id_of(name)
            self.wait_connected(second)
            waiting = ("wait", {"step-delay": WAIT_MS / 1000})
            for label in ("Beside", "Third"):
                self.author_workflow(
                    f"{label} {t}",
                    [("send-command", {"step-command": f"echo PR_{label.upper()}_{t}"}), waiting],
                )
                self.save_workflow()
            beside, third = self.workflow_id(f"Beside {t}"), self.workflow_id(f"Third {t}")
            answer = self.ids["triggered"]
            self.switch_to_tab(self.ids["tab"])
            self.run_automation(answer)
            self.switch_to_tab(second)
            self.run_automation(beside)
            asked = self.driver.exists("run-replace-dialog")
            self.wait(
                lambda: all(
                    self.driver.exists(f"automation-running-{a}") for a in (answer, beside)
                ),
                what="both runs running",
            )
            running = [a for a in (answer, beside) if self.driver.exists(f"automation-running-{a}")]
            self.shot(label="side-by-side")
            # In the same terminal: asked, and the one there is stopped.
            self.run_automation(third)
            self.wait(lambda: self.driver.exists("run-replace-dialog"), what="the question")
            self.shot(label="asked")
            self.driver.click("run-replace-confirm")
            stopped = self.wait(
                lambda: next(iter(self.automation_runs(beside)), None),
                what="the replaced run's record",
            )
            self.evidence(f"running {running}, asked {asked}, stopped {stopped}")
            for aid in (answer, third):
                if self.driver.exists(f"automation-stop-{aid}"):
                    try:
                        self.stop_automation(aid)
                    except AssertionError:
                        # The run ended on its own between the check and the click.
                        if self.driver.exists(f"automation-stop-{aid}"):
                            raise
            problems = side_by_side_problems(
                running=running, asked=asked, stopped=stopped, stopped_by=f"Third {t}"
            )
            assert not problems, problems

    def test_40_search(self):
        with self.step(
            "automation-sidebar.search",
            "The list is searched by name, and an empty result offers to clear the search",
            expect="the Automations sidebar with 'No automations match …' and Clear search",
        ):
            self.require("automation-sidebar.list")
            self.show_automations()
            self.driver.type("automation-search", f"typed {self.tag}")
            self.wait(
                lambda: not self.driver.exists(f"automation-item-{self.ids['triggered']}"),
                what="the other rows to go",
            )
            assert self.driver.exists(f"automation-item-{self.ids['typed']}")
            self.driver.type("automation-search", "no such automation")
            self.wait(
                lambda: self.driver.exists("automation-no-results"), what="the no-results state"
            )
            self.shot(label="no-results")
            self.driver.click("automation-clear-search-btn")
            self.wait(
                lambda: self.driver.exists(f"automation-item-{self.ids['triggered']}"),
                what="every row again",
            )

    def test_50_narrow(self):
        with self.step(
            "automation-sidebar.narrow",
            "At 800x600 and the narrowest sidebar, every row stays one line with a readable "
            "name (#8097)",
            expect="the 200px Automations sidebar: one-line rows, 'Answer …' with a bolt icon "
            "and a readable name; nothing cut off",
            screenshot=False,
        ):
            self.require("automation-sidebar.list")
            self.show_automations()
            self.state["sidebar_width"] = self.driver.get_state("sidebarWidth")
            self.driver.resize_window(*NARROW_WINDOW)
            # Dragged, not Home on the handle: a keypress focuses the handle and its
            # focus bar then shows in every shot as if it were lit at rest (#7548).
            current = self.driver.get_state("sidebarWidth")
            self.driver.drag(SIDEBAR_HANDLE, float(SIDEBAR_MIN_WIDTH) - float(current))
            try:
                self.wait(
                    lambda: self.driver.get_state("sidebarWidth") == SIDEBAR_MIN_WIDTH,
                    what="the sidebar at its narrowest width",
                )
                problems = []
                for kind in ("typed", "triggered"):
                    measured = self._measure_row(self.ids[kind])
                    self.evidence(f"{kind}: {measured}")
                    problems += row_layout_problems(measured)
                self.shot(label="narrow")
                assert not problems, problems
            finally:
                self._restore_layout()

    def test_60_local_process_not_offered(self):
        with self.step(
            "automation-sidebar.local-process",
            "With experimental features off, the Add step menu leaves out Run local process",
            expect="the editor's Add step menu without 'Run local process'",
            screenshot=False,
        ):
            assert not self._experimental_enabled(), "the run turned experimental features on"
            self.open_new_workflow()
            try:
                self.driver.click("automation-editor-add-step")
                self.wait(
                    lambda: self.driver.exists("automation-editor-add-step-wait"),
                    what="the Add step menu",
                )
                offered = self.driver.exists("automation-editor-add-step-run-local-process")
                self.shot(label="add-step")
                self.driver.press_key("Escape", "automation-editor-add-step-wait")
                self.evidence(f"Run local process offered: {offered}")
                assert not offered, "Run local process is offered with experimental features off"
            finally:
                self.cancel_clean_editor()

    def test_70_sections(self):
        with self.step(
            "automation-sidebar.sections",
            "Schedules and History are sections of the one sidebar, one open at a time",
            expect="the Automations sidebar with History open under the list, which keeps a few "
            "rows in view; Schedules closed again",
        ):
            self.require("automation-sidebar.list", "automation-sidebar.run")
            self.open_automation_schedules()
            row = f"schedule-item-{self.ids['schedule']}"
            self.wait(lambda: self.driver.exists(row), what="the schedule's row")
            # Open, it shares the room fairly with the list (#6115).
            problems = self._split_problems("schedules-section")
            assert not problems, problems
            self.open_automation_history()
            self.wait(lambda: self.driver.exists("automation-history-list"), what="the history")
            # The open one takes the room (#6045).
            self.wait(lambda: not self.driver.exists(row), what="Schedules to close")
            problems = self._split_problems("automation-history")
            self.shot(label="sections")
            assert not problems, problems
            self.close_automation_schedules()

    def _restart_with_hidden_views(self, hidden: list[str]) -> list[str]:
        """Restart on an older (v3) settings file that hides ``hidden``; the views hidden now."""
        layout = dict(self.persisted_settings().get("layout") or {})
        layout.setdefault("activityBarPosition", "left")
        layout.setdefault("sidebarPosition", "left")
        layout.setdefault("sidebarVisible", True)
        layout.setdefault("statusBarVisible", True)
        layout["hiddenActivityBarViews"] = hidden
        self.restart_app(
            between=lambda: self.write_settings_file(version="3", layout=layout)
        )
        # The layout loads a beat after the bridge connects.
        self.wait(
            lambda: not migrated_layout_problems(hidden, self._hidden_views()),
            what=f"the migrated hidden views of {hidden}",
        )
        return self._hidden_views()

    def _hidden_views(self) -> list[str]:
        layout = self.driver.get_state("layoutConfig") or {}
        return list(layout.get("hiddenActivityBarViews") or [])

    def test_80_hidden_views_migrate(self):
        with self.step(
            "automation-sidebar.migration",
            "Hiding both old views keeps Automations hidden; hiding one shows it",
            expect="after the restart on the older settings file that hid only Macros: the "
            "activity bar with its Automations icon",
        ):
            self.close_all_tabs()
            problems = []
            for hidden in (["tunnels", "workflows", "macros"], ["macros"]):
                after = self._restart_with_hidden_views(hidden)
                shown = self.driver.exists("activity-bar-automations")
                self.evidence(f"hidden {hidden} -> {after}; Automations shown {shown}")
                problems += migrated_layout_problems(hidden, after)
                if shown == ("automations" in after):
                    problems.append(f"hidden {hidden}: the Automations item shown is {shown}")
            assert not problems, problems
            self.switch_to_connections_sidebar()
