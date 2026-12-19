"""Export part of a list from Settings ▸ Import & migration in the real app (#8203).

Each of the three exports ("Export connections…", "Export automations…",
"Export workspaces…") opens one shared picker with every item ticked. These
journeys untick some, export, and read the file the stubbed native save dialog
was given (``driver.stub_native_dialog``, #4122):

1. *Automations*: a library of ``Caller`` (runs ``Callee``), ``Callee`` and
   ``Other`` is seeded while the app is down. Unticking everything and ticking
   ``Caller`` also ticks ``Callee``; the file holds those two and not ``Other``.
2. *Connections*: two local connections are created; one is unticked and the
   file holds only the other.
3. *Workspaces*: three workspaces are seeded; one is ticked off and the file
   holds the other two.

That a full export still works by default is covered by the suites that click
Export without touching the picker (``test_automation_export_folders.py``,
``test_native_dialogs.py``, ``test_favorites.py``). The pure grade is tested
app-free at the bottom. Marked ``integration``: the live class needs the built
test-bridge app.
"""

from __future__ import annotations

import json
import tempfile
import uuid
from pathlib import Path
from typing import Any, Sequence

import pytest

from termihub_harness import (
    AutomationSidebarUi,
    ConnectionsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.product_run.automation_files_grades import EXPORT_BUTTON, EXPORT_SUBMIT
from termihub_harness.store_versions import current_store_version

#: ``AutomationStore::CURRENT_VERSION`` (see ``test_sidebar_list_reorder.py``).
AUTOMATIONS_VERSION = "1"
STAMP = "2026-01-01T00:00:00+00:00"
AUTOMATION_PICKER = "automation-export-picker"
CONNECTION_EXPORT_BUTTON = "import-migration-json-export-btn"
CONNECTION_PICKER = "export-picker"
WORKSPACE_EXPORT_BUTTON = "import-migration-workspaces-export-btn"
WORKSPACE_PICKER = "workspace-export-picker"
WORKSPACE_SUBMIT = "workspace-export-submit"


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def automation_record(automation_id: str, name: str, runs: str | None = None) -> dict[str, Any]:
    step: dict[str, Any] = (
        {"kind": "run-automation", "automationId": runs}
        if runs
        else {"kind": "send-command", "command": f"echo {automation_id}"}
    )
    return {
        "id": automation_id,
        "name": name,
        "steps": [step],
        "triggers": [],
        "createdAt": STAMP,
        "updatedAt": STAMP,
    }


def automations_doc(tag: str) -> dict[str, Any]:
    """``Caller`` runs ``Callee``; ``Other`` runs nothing."""
    return {
        "version": AUTOMATIONS_VERSION,
        "automations": [
            automation_record(f"caller-{tag}", f"Caller {tag}", runs=f"callee-{tag}"),
            automation_record(f"callee-{tag}", f"Callee {tag}"),
            automation_record(f"other-{tag}", f"Other {tag}"),
        ],
    }


def workspaces_doc(tag: str, version: str) -> dict[str, Any]:
    return {
        "version": version,
        "workspaces": [
            {
                "id": f"ws-{key}-{tag}",
                "name": f"{key.title()} {tag}",
                "tabGroups": [{"name": "Main", "layout": {"type": "leaf", "tabs": []}}],
            }
            for key in ("alpha", "beta", "gamma")
        ],
    }


def names_in(text: str, key: str) -> list[str]:
    """The names of the ``key`` list of an export file; ``[]`` if it cannot be read."""
    try:
        doc = json.loads(text)
    except ValueError:
        return []
    return [e.get("name", "") for e in doc.get(key) or [] if isinstance(e, dict)]


def connection_names(node: Any) -> list[str]:
    """Every connection's name in a connection export's tree, folders walked."""
    out: list[str] = []
    for child in node.get("children") or [] if isinstance(node, dict) else []:
        if child.get("type") == "folder":
            out += connection_names(child)
        else:
            out.append(child.get("name", ""))
    return out


def pick_problems(got: Sequence[str], expected: Sequence[str]) -> list[str]:
    """What a partial export got wrong: missing or extra names."""
    problems = [f"{n!r} is not in the file" for n in expected if n not in got]
    problems += [f"{n!r} is in the file but was not ticked" for n in got if n not in expected]
    return problems


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestExportPick(AutomationSidebarUi, ConnectionsUi, SettingsUi, SidebarUi, SystemTest):
    """Each Settings export writes only what is ticked in its picker."""

    def reset_before_rerun(self) -> None:
        self.dismiss_modals("export-submit", EXPORT_SUBMIT, WORKSPACE_SUBMIT)

    def _target(self, prefix: str) -> Path:
        return Path(tempfile.mkdtemp(prefix=f"thub-{prefix}-")) / "export.json"

    def _write(self, name: str, doc: dict[str, Any]) -> None:
        (Path(self.config_dir) / name).write_text(json.dumps(doc, indent=2), encoding="utf-8")

    def _checked(self, testid: str) -> str | None:
        return self.driver.get_attribute(testid, "aria-checked")

    def _written(self, target: Path) -> str:
        return self.wait(
            lambda: target.exists() and target.stat().st_size > 0 and target.read_text("utf-8"),
            what=f"the export to be written to {target}",
        )

    def test_automation_export_takes_the_pick_and_what_it_runs(self):
        tag = uuid.uuid4().hex[:8]
        self.restart_app(between=lambda: self._write("automations.json", automations_doc(tag)))
        self.wait(
            lambda: len(
                [a for a in self.driver.get_state("automations") or [] if tag in a["name"]]
            )
            == 3,
            what="the seeded automations to load",
        )
        self.open_import_migration_action(EXPORT_BUTTON)
        self.wait(lambda: self.driver.exists(EXPORT_SUBMIT), what="the export picker")
        self.driver.click(f"{AUTOMATION_PICKER}-select-all")  # untick everything
        self.driver.click(f"{AUTOMATION_PICKER}-check-caller-{tag}")
        self.wait(
            lambda: self._checked(f"{AUTOMATION_PICKER}-check-callee-{tag}") == "true",
            what="the automation Caller runs to be ticked with it",
        )
        assert self._checked(f"{AUTOMATION_PICKER}-check-other-{tag}") == "false"

        target = self._target("automation-pick")
        self.driver.stub_native_dialog("save", target)
        self.driver.click(EXPORT_SUBMIT)
        got = names_in(self._written(target), "automations")
        problems = pick_problems(got, [f"Caller {tag}", f"Callee {tag}"])
        assert not problems, problems

    def test_connection_export_takes_only_the_ticked_ones(self):
        kept, left = unique_name("pick-kept"), unique_name("pick-left")
        self.create_local_connection(kept)
        self.create_local_connection(left)
        left_id = self.require_connection(left)["id"]

        self.open_import_migration_action(CONNECTION_EXPORT_BUTTON)
        self.wait(lambda: self.driver.exists("export-submit"), what="the export dialog")
        self.driver.click(f"{CONNECTION_PICKER}-check-{left_id}")
        self.driver.click("export-mode-plain")
        target = self._target("connection-pick")
        self.driver.stub_native_dialog("save", target)
        self.driver.click("export-submit")
        got = connection_names(json.loads(self._written(target)))
        assert kept in got, got
        assert left not in got, got

    def test_workspace_export_takes_only_the_ticked_ones(self):
        tag = uuid.uuid4().hex[:8]
        version = str(current_store_version("workspaces.json"))
        self.restart_app(
            between=lambda: self._write("workspaces.json", workspaces_doc(tag, version))
        )
        self.wait(
            lambda: len(
                [w for w in self.driver.get_state("workspaces") or [] if tag in w["name"]]
            )
            == 3,
            what="the seeded workspaces to load",
        )
        self.open_import_migration_action(WORKSPACE_EXPORT_BUTTON)
        self.wait(lambda: self.driver.exists(WORKSPACE_SUBMIT), what="the export picker")
        self.driver.click(f"{WORKSPACE_PICKER}-check-ws-beta-{tag}")
        target = self._target("workspace-pick")
        self.driver.stub_native_dialog("save", target)
        self.driver.click(WORKSPACE_SUBMIT)
        got = [n for n in names_in(self._written(target), "workspaces") if tag in n]
        problems = pick_problems(got, [f"Alpha {tag}", f"Gamma {tag}"])
        assert not problems, problems


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_pick_problems_names_missing_and_extra():
    assert pick_problems(["A", "B"], ["A", "B"]) == []
    assert pick_problems(["A", "C"], ["A", "B"]) == [
        "'B' is not in the file",
        "'C' is in the file but was not ticked",
    ]


def test_connection_names_walk_folders():
    doc = {
        "children": [
            {"type": "folder", "name": "Lab", "children": [{"type": "connection", "name": "a"}]},
            {"type": "connection", "name": "b"},
        ]
    }
    assert connection_names(doc) == ["a", "b"]


def test_the_seed_has_a_caller_of_the_callee():
    doc = automations_doc("t")
    caller = doc["automations"][0]
    assert caller["steps"][0] == {"kind": "run-automation", "automationId": "callee-t"}
    assert names_in(json.dumps(doc), "automations") == ["Caller t", "Callee t", "Other t"]
