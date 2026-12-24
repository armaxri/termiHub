"""The post-merge smoke subset stays small, fixture-free and real (#7310).

``.github/workflows/post-merge-smoke.yml`` runs ``-m "integration and smoke"``
after each merge, against the app Dev Build already built, in about ten
minutes and without a Docker fixture or an agent. This reads the marked tests
from the source (no app, no collection) and fails when the subset stops being
that: it grows past its bound, pulls in a fixture, or marks a test that the
lane would not select.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

from termihub_harness import tool_preflight

_TESTS = Path(__file__).resolve().parent

#: One or two per surface. The audit asked for "about 30"; the lane's budget
#: (about ten minutes, one app launch per class) is the real bound.
MAX_SMOKE_TESTS = 30
#: Fewer than this and a whole surface went missing unnoticed.
MIN_SMOKE_TESTS = 15
#: Every smoke class costs an app launch; a class is a surface, not a suite.
MAX_PER_CLASS = 2

#: The surfaces the smoke must keep covering: test module -> why it is there.
SURFACES = {
    "test_local_shell.py": "connect: a saved connection opens a terminal that runs a command",
    "test_connection_crud.py": "connection editor: save and connect, duplicate-name error copy",
    "test_editor.py": "file editor: edit, save, dirty marker",
    "test_settings.py": "settings open as a tab",
    "test_session_restore_ui.py": "restore: tabs, splits and groups after a restart",
    "test_backup_restore.py": "backup and restore with a restart",
    "test_os_credential_store.py": "credentials: a saved password reaches the OS store",
    "test_update_check_hermetic.py": "updates: Check for updates against a loopback feed",
    "test_file_browser_local.py": "file browser: create, context menu, delete",
    "test_transfer_queue.py": "transfer queue: a failed row's copy and actions",
    "test_tab_management.py": "tabs: a new terminal tab",
    "test_split_views.py": "split view",
    "test_favorites.py": "favourites: star, group, stored key",
    "test_bulk_edit.py": "bulk edit: dialog, toast, what is stored",
    "test_network_tools.py": "network tools sidebar",
    "test_workflow_automation.py": "automations: a stored workflow reaches the terminal",
    "test_export_import.py": "export dialog: encrypted mode copy",
    "test_app_lifecycle.py": "the app restarts and the bridge reconnects",
}


def _marks(node: ast.AST) -> list[str]:
    """The ``pytest.mark.<name>`` names in a decorator list or a pytestmark value."""
    names = []
    for sub in ast.walk(node):
        if (
            isinstance(sub, ast.Attribute)
            and isinstance(sub.value, ast.Attribute)
            and sub.value.attr == "mark"
        ):
            names.append(sub.attr)
    return names


def _decorator_marks(node) -> list[str]:
    return [name for deco in node.decorator_list for name in _marks(deco)]


def _module_marks(tree: ast.Module) -> list[str]:
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "pytestmark" for t in node.targets
        ):
            return _marks(node.value)
    return []


def _smoke_tests() -> list[dict]:
    found = []
    for path in sorted(_TESTS.glob("test_*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        module_marks = _module_marks(tree)
        scopes = [(None, [], tree.body)] + [
            (node, _decorator_marks(node), node.body)
            for node in tree.body
            if isinstance(node, ast.ClassDef)
        ]
        for cls, class_marks, body in scopes:
            for node in body:
                if not isinstance(node, ast.FunctionDef) or not node.name.startswith("test_"):
                    continue
                own = _decorator_marks(node)
                if "smoke" not in own + class_marks + module_marks:
                    continue
                found.append(
                    {
                        "module": path.name,
                        "cls": cls,
                        "name": node.name,
                        "marks": set(own + class_marks + module_marks),
                        "args": [a.arg for a in node.args.args if a.arg != "self"],
                    }
                )
    return found


SMOKE = _smoke_tests()


def test_the_smoke_subset_is_small():
    assert MIN_SMOKE_TESTS <= len(SMOKE) <= MAX_SMOKE_TESTS, len(SMOKE)
    per_class: dict[tuple[str, str], int] = {}
    for test in SMOKE:
        key = (test["module"], test["cls"].name if test["cls"] else "")
        per_class[key] = per_class.get(key, 0) + 1
    crowded = {key: n for key, n in per_class.items() if n > MAX_PER_CLASS}
    assert not crowded, f"more than {MAX_PER_CLASS} smoke tests in one class: {crowded}"


def test_every_listed_surface_has_a_smoke_test_and_every_smoke_test_a_listed_surface():
    assert {test["module"] for test in SMOKE} == set(SURFACES)


@pytest.mark.parametrize("test", SMOKE, ids=lambda t: f"{t['module']}::{t['name']}")
def test_a_smoke_test_is_a_plain_real_app_test_without_fixtures(test):
    marks = test["marks"]
    # The lane selects `integration and smoke`; the on-demand lanes deselect
    # their tests, and a guided-manual test never runs unattended.
    assert "integration" in marks, "the lane would not select it"
    assert not marks & {"product_run", "update_rehearsal", "manual"}, marks
    # No Docker fixture, no agent, no virtual serial port: through a marker…
    assert not marks & {"usefixtures", "native_sshd", "requires_tools"}, marks
    # …or through an argument (a container fixture is a function argument).
    needs = [arg for arg in test["args"] if arg in tool_preflight.FIXTURE_TOOLS]
    assert not needs, f"fixtures that need runner tools: {needs}"
    assert not [a for a in test["args"] if a.endswith("_fixtures") or "agent" in a], test["args"]
    # One app per class: a smoke test lives in a SystemTest class.
    assert test["cls"] is not None, "a smoke test drives the app from a suite class"
