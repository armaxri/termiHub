"""The status bar's Automations chip in the real app (#9552, #9567).

The chip has vitest coverage (``AutomationRunStatus.test.tsx``,
``HiddenStatusBarPill.test.tsx``) that sets the run view by hand, and a gallery
shot (``status-bar--running``). This journey makes the app produce the run the
chip reports, on two local-shell terminals:

1. **A running run.** A three-step automation (echo, a long wait, echo) is run
   on the first terminal and its progress toast hidden. The chip reads "1
   automation running · step 2 of 3", in the running tone.
2. **Show.** With the second terminal in front, the chip's menu entry "Show
   <terminal>" brings the first one back to the front.
3. **Hidden status bar.** With Customize layout ▸ Status bar ▸ Visible off (what
   the Zen preset turns off), the bar is gone and the chip shows in the
   top-right pill (``status-bar-pill``), with the same words.
4. **Stop.** With the bar shown again, the menu's Stop ends the run: it is
   recorded as cancelled, its last step never types, and the chip goes.
5. **A waiting run.** An automation whose one step waits for the user puts the
   chip in the waiting tone (``data-run-state="waiting"``); its Stop ends it.

The chip's menu entries are keyed by the run (``…-show-<run id>``): the chip
carries those keys in ``data-run-keys``. Experimental features stay off.
"""

from __future__ import annotations

from typing import Any

import pytest

from termihub_harness import (
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    WorkflowUi,
    unique_name,
)

pytestmark = pytest.mark.integration

CHIP = "automation-run-status"
CHIP_MENU = "automation-run-status-menu"
PILL = "status-bar-pill"
STATUS_BAR = "status-bar"
#: The progress toast's Hide (``runProgressToast``): the run goes on.
PROGRESS_HIDE = "automation-progress-hide"
#: The bar shows the run waiting for the user, with its own Continue / Stop.
WAITS = "automation-waits"
LAYOUT_CLOSE = "layout-close"
STATUS_BAR_VISIBLE = "layout-statusbar-visible"
#: How long the middle step waits: long enough for every check before Stop.
WAIT_S = 120
#: How long a run takes to end once stopped.
STOP_BUDGET = 30.0


class TestAutomationsStatusChip(
    ConnectionsUi, TabsUi, WorkflowUi, SidebarUi, SystemTest
):
    """A running automation shows in the status bar, and its chip shows and stops it."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the layout dialog or the editor open, the
        # status bar hidden, or a run going on: close, show the bar, stop it.
        self.dismiss_modals(LAYOUT_CLOSE, "automation-editor-dialog", CHIP_MENU)
        if not self.driver.get_state("layoutConfig.statusBarVisible"):
            self._set_status_bar_visible(True)
        for key in self._run_keys():
            self._chip_menu(f"automation-run-status-stop-{key}")
        self.wait(
            lambda: not self.driver.exists(CHIP), timeout=STOP_BUDGET, what="no run"
        )
        self.reset_tabs()

    # ── the chip ─────────────────────────────────────────────────────────────
    def _chip_label(self) -> str:
        """The chip's accessible name: its text, then what a click does."""
        return self.driver.get_attribute(CHIP, "aria-label") or ""

    def _expect_chip(self, text: str, what: str) -> None:
        """Wait for the chip to say ``text`` (its words before the click hint)."""
        self.wait(
            lambda: (
                self.driver.exists(CHIP)
                and self._chip_label() == f"{text}. Click to show or stop it."
            ),
            what=what,
        )

    def _run_keys(self) -> list[str]:
        """The keys of the chip menu's per-run entries; empty without a chip."""
        if not self.driver.exists(CHIP):
            return []
        return (self.driver.get_attribute(CHIP, "data-run-keys") or "").split()

    def _only_run_key(self) -> str:
        keys = self.wait(lambda: self._run_keys(), what="the chip's run key")
        assert len(keys) == 1, f"one run expected, the chip names {keys}"
        return keys[0]

    def _chip_menu(self, entry: str) -> None:
        """Open the chip's menu and choose ``entry`` (a test id in it)."""
        self.driver.click(CHIP)
        self.wait(lambda: self.driver.exists(CHIP_MENU), what="the chip's menu")
        self.wait(lambda: self.driver.exists(entry), what=f"the menu entry {entry}")
        self.driver.click(entry)
        self.wait(
            lambda: not self.driver.exists(CHIP_MENU), what="the chip's menu to close"
        )

    def _hide_progress_toast(self) -> None:
        """Hide the run's progress toast: it would cover the bar's trailing end."""
        self.wait(
            lambda: self.driver.exists(PROGRESS_HIDE), what="the run's progress toast"
        )
        self.driver.click(PROGRESS_HIDE)
        self.wait(
            lambda: not self.driver.exists(PROGRESS_HIDE), what="the toast to hide"
        )

    # ── layout ───────────────────────────────────────────────────────────────
    def _set_status_bar_visible(self, visible: bool) -> None:
        """Customize layout ▸ Status bar ▸ Visible, as the Zen preset sets it."""
        self.driver.click("activity-bar-settings")
        self.wait(
            lambda: self.driver.exists("settings-menu-customize-layout"),
            what="the gear menu",
        )
        self.driver.click("settings-menu-customize-layout")
        self.wait(
            lambda: self.driver.exists(LAYOUT_CLOSE), what="the customize layout dialog"
        )
        if bool(self.driver.get_state("layoutConfig.statusBarVisible")) != visible:
            self.driver.click(STATUS_BAR_VISIBLE)
        self.wait(
            lambda: (
                bool(self.driver.get_state("layoutConfig.statusBarVisible")) == visible
            ),
            what=f"the status bar {'shown' if visible else 'hidden'}",
        )
        self.driver.click(LAYOUT_CLOSE)
        self.wait(
            lambda: not self.driver.exists(LAYOUT_CLOSE), what="the dialog to close"
        )

    # ── state ────────────────────────────────────────────────────────────────
    def _runs_of(self, automation_id: str) -> list[dict[str, Any]]:
        runs = self.driver.get_state("automationRuns") or []
        return [
            r
            for r in runs
            if isinstance(r, dict) and r.get("automationId") == automation_id
        ]

    def _active_tab_id(self) -> str:
        return (self.active_tab() or {}).get("id") or ""

    def _bring_to_front(self, tab_id: str) -> None:
        self.switch_to_tab(tab_id)
        self.wait(
            lambda: self._active_tab_id() == tab_id, what=f"tab {tab_id} in front"
        )

    def _terminal(self, name: str) -> str:
        """A connected local-shell terminal called ``name``; return its tab id."""
        self.switch_to_connections_sidebar()
        self.create_local_connection(name, connect=True)
        tab_id = self.tab_id_of(name)
        # The shell's prompt: the run's first step must not type before it.
        self.wait(
            lambda: self.driver.read_terminal(tab_id).strip(),
            timeout=60.0,
            what=f"the {name!r} shell's prompt",
        )
        return tab_id

    # ── authoring ────────────────────────────────────────────────────────────
    def _create_slow_automation(self, name: str, start: str, done: str) -> str:
        """Echo ``start``, wait WAIT_S seconds, echo ``done``; return its id."""
        self.open_new_workflow()
        self.add_step("send-command")
        self.set_command(0, f"echo {start}")
        self.add_step("wait")
        self.driver.type("automation-editor-step-delay-1", str(WAIT_S))
        self.add_step("send-command")
        self.set_command(2, f"echo {done}")
        self.set_name(name)
        self.save_workflow()
        return self.workflow_id(name)

    def _create_waiting_automation(self, name: str) -> str:
        """One "Wait for you" step; return its id."""
        self.open_new_workflow()
        self.add_step("wait-for-user")
        self.driver.type("automation-editor-step-message-0", "Check the chip")
        self.set_name(name)
        self.save_workflow()
        return self.workflow_id(name)

    # ── the journey ──────────────────────────────────────────────────────────
    def test_chip_shows_and_stops_a_running_automation(self):
        target_name = unique_name("chip-target")
        other_name = unique_name("chip-other")
        target = self._terminal(target_name)
        other = self._terminal(other_name)

        start = unique_name("CHIP_START").replace("-", "_")
        done = unique_name("CHIP_DONE").replace("-", "_")
        slow_name = unique_name("chip-slow")
        slow_id = self._create_slow_automation(slow_name, start, done)
        assert not self.driver.exists(CHIP), "the chip shows before anything runs"

        # 1. Run it on the target terminal, hide its toast: the chip says so.
        self._bring_to_front(target)
        self.run_automation(slow_id)
        self._hide_progress_toast()
        self.wait(
            lambda: (
                start in self.driver.read_terminal(target).replace(f"echo {start}", "")
            ),
            timeout=30.0,
            what="the first step to run",
        )
        self._expect_chip(
            "1 automation running · step 2 of 3", "the chip at the wait step"
        )
        assert self.driver.get_attribute(CHIP, "data-run-state") == "running"
        assert self.driver.get_attribute(CHIP, "data-status-warning") is None
        key = self._only_run_key()

        # 2. Show <terminal> brings the run's terminal to the front.
        self._bring_to_front(other)
        self._chip_menu(f"automation-run-status-show-{key}")
        self.wait(
            lambda: self._active_tab_id() == target, what="the run's terminal in front"
        )

        # 3. With the status bar hidden, the chip shows in the top-right pill.
        self._set_status_bar_visible(False)
        assert not self.driver.exists(STATUS_BAR), "the status bar still shows"
        self.wait(lambda: self.driver.exists(PILL), what="the hidden status bar's pill")
        self._expect_chip("1 automation running · step 2 of 3", "the chip in the pill")
        assert "1 automation running" in (self.driver.get_text(PILL) or "")
        self._set_status_bar_visible(True)
        self.wait(
            lambda: not self.driver.exists(PILL),
            what="the pill to go with the bar back",
        )
        self.wait(lambda: self.driver.exists(STATUS_BAR), what="the status bar")

        # 4. Stop ends the run before its last step, and the chip goes.
        self._expect_chip(
            "1 automation running · step 2 of 3", "the chip in the bar again"
        )
        self._chip_menu(f"automation-run-status-stop-{key}")
        self.wait(
            lambda: not self.driver.exists(CHIP),
            timeout=STOP_BUDGET,
            what="the chip to go",
        )
        runs = self.wait(
            lambda: self._runs_of(slow_id), timeout=STOP_BUDGET, what="its record"
        )
        assert [r.get("status") for r in runs] == ["cancelled"], runs
        assert done not in self.driver.read_terminal(target).replace(
            f"echo {done}", ""
        ), "the stopped run went on to its last step"

        # 5. A run that waits for the user puts the chip in the waiting tone.
        waiting_id = self._create_waiting_automation(unique_name("chip-waits"))
        self._bring_to_front(target)
        self.run_automation(waiting_id)
        self.wait(
            lambda: self.driver.exists(WAITS), what="the run to wait for the user"
        )
        # The wait bar says it: the run's progress toast goes on its own while the
        # run waits (``waitForUser`` in ``workflowRunOnTarget.ts``), so there is
        # nothing to hide. Clicking its Hide raced the toast's exit.
        self.wait(
            lambda: not self.driver.exists(PROGRESS_HIDE),
            what="the progress toast to give way to the wait bar",
        )
        self._expect_chip(
            "1 automation running · step 1 of 1 waits for you",
            "the chip in the waiting tone",
        )
        assert self.driver.get_attribute(CHIP, "data-run-state") == "waiting"
        assert self.driver.get_attribute(CHIP, "data-status-warning") == "true"
        self._chip_menu(f"automation-run-status-stop-{self._only_run_key()}")
        self.wait(
            lambda: not self.driver.exists(CHIP),
            timeout=STOP_BUDGET,
            what="the chip to go",
        )
        self.wait(
            lambda: not self.driver.get_state("automationWaits"),
            what="the wait to end with it",
        )
