"""Product run: Back / Forward in the file browser (#7325, audit U-04).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Back / Forward (#7101) showed in earlier runs only as two
buttons in other steps' captures; no step used them. Steps, each with a
window capture:

* ``files.history.back``: after entering two folders, Back is offered and
  names the folder it opens; Forward is not offered. Back returns one folder;
* ``files.history.forward``: Forward then names the folder that was left and
  returns to it; at the newest folder it is no longer offered.

The browser is a local one on a scratch folder in the run directory, so no
server is needed. The ``test_grade_*`` functions grade fixed values without an
app (normal lane).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, ClassVar

import pytest

from termihub_harness import (
    ConnectionsUi,
    FilesUi,
    ShellFsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.december_features import (
    history_button_problems,
    history_tooltip_problems,
)

#: The two nested folders this run creates and walks.
OUTER, INNER = "projects", "termihub"


# ── app-free grade tests ──────────────────────────────────────────────────
def _state(at: str, back: bool, forward: bool) -> dict[str, Any]:
    return {"at": at, "back": back, "forward": forward}


def test_grade_buttons_offered_exactly_when_there_is_a_folder_pass():
    states = [_state("start", False, False), _state("inner", True, False), _state("outer", True, True)]
    expected = [(False, False), (True, False), (True, True)]
    assert history_button_problems(states, expected) == []


def test_grade_a_button_offered_with_nowhere_to_go_fails():
    problems = history_button_problems([_state("start", True, False)], [(False, False)])
    assert problems == ["at start: Back is offered, expected not offered"]
    problems = history_button_problems([_state("outer", True, False)], [(True, True)])
    assert problems == ["at outer: Forward is not offered, expected offered"]
    assert history_button_problems([], [(False, False)]) == [
        "0 states were read, 1 were expected"
    ]


def test_grade_an_enabled_button_names_the_folder_it_opens():
    assert history_tooltip_problems("Back to projects", "projects") == []
    assert history_tooltip_problems("Back", "projects") != []
    assert history_tooltip_problems(None, "projects") == ["the button has no accessible name"]


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunFileHistory(
    ProductRunUi, FilesUi, ShellFsUi, TerminalUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest
):
    phase = "File browser history"
    request_timeout = 90.0
    paths: ClassVar[dict[str, str]] = {}

    def _state(self, at: str) -> dict[str, Any]:
        return {
            "at": at,
            "back": self.history_step_available("back"),
            "forward": self.history_step_available("forward"),
        }

    def _label(self, direction: str) -> str:
        control = self.HISTORY_BACK if direction == "back" else self.HISTORY_FORWARD
        return self.driver.get_attribute(control, "aria-label") or ""

    def test_10_back(self):
        with self.step(
            "files.history.back",
            "After entering two folders, Back is offered, names its folder and returns to it",
            expect="the Files sidebar on the 'projects' folder with Back and Forward "
            "both enabled in its header",
            expect_testid=self.HISTORY_BACK,
        ):
            self.close_all_tabs()
            root = self.recorder.run_dir / "file-history"
            (root / OUTER / INNER).mkdir(parents=True, exist_ok=True)
            (root / OUTER / INNER / "README.md").write_text("# termihub\n", encoding="utf-8")
            (root / OUTER / "notes.txt").write_text("notes\n", encoding="utf-8")
            self.open_cwd_following_terminal()
            self.switch_to_connections_sidebar()
            self.run_command(f'cd "{str(root).replace(chr(92), "/")}"')
            self.switch_to_files_sidebar()
            start = self.wait_for_path_contains(root.name)
            states = [self._state("the start folder")]
            outer = self.enter_directory(OUTER)
            inner = self.enter_directory(INNER)
            states.append(self._state("the second folder entered"))
            label = self._label("back")
            self.evidence(f"Back at {inner}: {label!r}")
            problems = history_tooltip_problems(label, OUTER)
            went = self.history_step("back")
            states.append(self._state("after one Back"))
            self.evidence(f"Back opened {went}; states: {states}")
            type(self).paths = {"start": start, "outer": outer, "inner": inner}
            problems += history_button_problems(states, [(False, False), (True, False), (True, True)])
            if went != outer:
                problems.append(f"Back opened {went!r}, not {outer!r}")
            assert not problems, problems

    def test_20_forward(self):
        with self.step(
            "files.history.forward",
            "Forward names the folder that was left and returns to it; then it is spent",
            expect="the Files sidebar back on the 'termihub' folder (README.md), Back "
            "enabled and Forward disabled",
            expect_testid=self.HISTORY_FORWARD,
        ):
            self.require("files.history.back")
            label = self._label("forward")
            self.evidence(f"Forward at {self.file_browser_path()}: {label!r}")
            problems = history_tooltip_problems(label, INNER)
            went = self.history_step("forward")
            self.wait_for_file_row("README.md", refresh_every=0)
            state = self._state("after Forward")
            self.evidence(f"Forward opened {went}; state: {state}")
            problems += history_button_problems([state], [(True, False)])
            if went != self.paths["inner"]:
                problems.append(f"Forward opened {went!r}, not {self.paths['inner']!r}")
            assert not problems, problems
        self.switch_to_connections_sidebar()
        self.close_all_tabs()
