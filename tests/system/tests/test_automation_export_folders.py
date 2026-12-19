"""Export and import automations with their folders in the real app (#8020, #7987).

#7987 made an export keep the Automations list's folders: each automation is
written with its folder's path (``folderPath: ["Deploy", "Prod"]``), and
**Export all** also lists every folder, the empty ones included. An import puts
each automation into the folder of that path, using a folder that already
exists with that name in that place and creating the others. Unit, store and
import-dialog component tests cover the parts; this suite drives the real app.

Both journeys seed a library while the app is down (so the relaunch loads it):
automations in a nested folder (``Deploy / Prod``), in its parent (``Deploy``)
and at the top level, plus an empty nested folder (``Deploy / Staging``) and an
empty top-level one (``Archive``). They export it with Settings ▸ Import &
migration ▸ **Export automations…** with every one ticked (the native save dialog is answered by the bridge)
and check the file. Then:

1. *Round trip*: the library is wiped while the app is down, the file is
   imported, and the folders, their nesting, the empty folders and where each
   automation went are checked in the store, in the rendered sidebar (each
   folder row's level, each row's indent, and every row below its folder) and in
   ``automations.json``. The import's result names the folder of each one.
2. *Reuse*: the library is replaced by one that already has a ``Deploy`` folder
   holding an automation of its own. Importing the same file creates no second
   ``Deploy``: ``Prod`` and ``Staging`` go into the existing one, and its own
   automation stays.

The pure helpers (seed documents, path readers, the export grade) are tested
app-free at the bottom of the file. Marked ``integration``: the live class
needs the built test-bridge app.
"""

from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import AutomationSidebarUi, SidebarUi, SystemTest
from termihub_harness.product_run.automation_files_grades import (
    EXPORT_BUTTON,
    EXPORT_SUBMIT,
    IMPORT_BUTTON,
    IMPORT_DIALOG,
)

#: ``AutomationStore::CURRENT_VERSION`` (see ``test_sidebar_list_reorder.py``).
AUTOMATIONS_VERSION = "1"
AUTOMATIONS_FILE = "automations.json"
STAMP = "2026-01-01T00:00:00+00:00"
FILES_ENTRY = "automation-files-btn"
#: The Automations toolbar's one "…", which ends with FILES_ENTRY (#8178).
TOOLBAR_MENU = "automation-toolbar-overflow"
IMPORT_CLOSE = "automation-import-close"

#: The seeded folders, parents first: ``(key, name, parent key)``. ``Staging``
#: and ``Archive`` hold nothing.
FOLDERS: tuple[tuple[str, str, Optional[str]], ...] = (
    ("deploy", "Deploy", None),
    ("prod", "Prod", "deploy"),
    ("staging", "Staging", "deploy"),
    ("archive", "Archive", None),
)
#: The seeded automations: ``(key, name, folder key)``; ``None`` = top level.
AUTOMATIONS: tuple[tuple[str, str, Optional[str]], ...] = (
    ("ship", "Ship", "prod"),
    ("build", "Build", "deploy"),
    ("loose", "Loose", None),
)
#: Every folder's path, the empty ones included.
FOLDER_PATHS: frozenset[tuple[str, ...]] = frozenset(
    {("Deploy",), ("Deploy", "Prod"), ("Deploy", "Staging"), ("Archive",)}
)
#: Where each seeded automation is (by its name without the tag).
PLACES: dict[str, tuple[str, ...]] = {
    "Ship": ("Deploy", "Prod"),
    "Build": ("Deploy",),
    "Loose": (),
}


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def folder_record(folder_id: str, name: str, parent_id: Optional[str]) -> dict[str, Any]:
    return {"id": folder_id, "name": name, "parentId": parent_id, "isExpanded": True}


def automation_record(
    automation_id: str, name: str, folder_id: Optional[str]
) -> dict[str, Any]:
    record: dict[str, Any] = {
        "id": automation_id,
        "name": name,
        "steps": [{"kind": "send-command", "command": f"echo {automation_id}"}],
        "triggers": [],
        "createdAt": STAMP,
        "updatedAt": STAMP,
    }
    if folder_id is not None:
        record["folderId"] = folder_id
    return record


def library_doc(
    automations: list[dict[str, Any]], folders: list[dict[str, Any]]
) -> dict[str, Any]:
    """An ``automations.json`` document."""
    doc: dict[str, Any] = {"version": AUTOMATIONS_VERSION, "automations": automations}
    if folders:
        doc["folders"] = folders
    return doc


def seed_doc(tag: str) -> dict[str, Any]:
    """The seeded library of :data:`FOLDERS` and :data:`AUTOMATIONS`, unique per ``tag``."""
    fid = {key: f"f-{key}-{tag}" for key, _, _ in FOLDERS}
    folders = [
        folder_record(fid[key], name, fid[parent] if parent else None)
        for key, name, parent in FOLDERS
    ]
    automations = [
        automation_record(f"a-{key}-{tag}", f"{name} {tag}", fid[folder] if folder else None)
        for key, name, folder in AUTOMATIONS
    ]
    return library_doc(automations, folders)


def path_of(folders: list[dict[str, Any]], folder_id: Optional[str]) -> tuple[str, ...]:
    """The names from the top down to ``folder_id``; ``()`` at the top level."""
    by_id = {f.get("id"): f for f in folders if isinstance(f, dict)}
    names: list[str] = []
    seen: set[str] = set()
    while folder_id is not None and folder_id in by_id and folder_id not in seen:
        seen.add(folder_id)
        folder = by_id[folder_id]
        names.append(folder.get("name", ""))
        folder_id = folder.get("parentId")
    return tuple(reversed(names))


def all_paths(folders: Any) -> list[tuple[str, ...]]:
    """Every folder's path, duplicates kept (a duplicate is a folder made twice)."""
    if not isinstance(folders, list):
        return []
    return sorted(path_of(folders, f.get("id")) for f in folders if isinstance(f, dict))


def placement(
    automations: Any, folders: Any, names: dict[str, str]
) -> dict[str, Optional[tuple[str, ...]]]:
    """For each ``label → stored name``, the path of the folder it is in; ``None`` if missing."""
    items = automations if isinstance(automations, list) else []
    folder_list = folders if isinstance(folders, list) else []
    out: dict[str, Optional[tuple[str, ...]]] = {}
    for label, name in names.items():
        found = next((a for a in items if isinstance(a, dict) and a.get("name") == name), None)
        out[label] = None if found is None else path_of(folder_list, found.get("folderId"))
    return out


def export_problems(text: str, tag: str) -> list[str]:
    """What an Export all file of the seeded library gets wrong about folders."""
    try:
        doc = json.loads(text)
    except ValueError as err:
        return [f"the export is not JSON ({err})"]
    problems = []
    listed = {tuple(p) for p in doc.get("folders") or [] if isinstance(p, list)}
    if listed != FOLDER_PATHS:
        problems.append(f"the export lists the folders {sorted(listed)}")
    entries = {e.get("name"): e for e in doc.get("automations") or [] if isinstance(e, dict)}
    for label, place in PLACES.items():
        entry = entries.get(f"{label} {tag}")
        if entry is None:
            problems.append(f"'{label}' is not in the export")
            continue
        if "folderId" in entry:
            problems.append(f"'{label}' carries this library's folder id")
        got = tuple(entry["folderPath"]) if "folderPath" in entry else ()
        if got != place:
            problems.append(f"'{label}' is exported in {got}, not {place}")
    return problems


def indent_px(style: Optional[str]) -> int:
    """The ``padding-left`` of an inline ``style``; 0 when it has none."""
    match = re.search(r"padding-left:\s*(\d+(?:\.\d+)?)px", style or "")
    return round(float(match.group(1))) if match else 0


def item_indent(depth: int) -> int:
    """An automation row's indent at ``depth``, as AutomationRow sets it.

    At the top it is ``treeRowPaddingLeft(0)`` (8px, like a top connection row, #8097);
    inside a folder ``treeItemPaddingLeft`` (row padding plus the chevron column).
    """
    return 8 if depth == 0 else depth * 16 + 8 + 20


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestAutomationExportFolders(AutomationSidebarUi, SidebarUi, SystemTest):
    """Export all → import keeps the folders, and reuses the ones that exist."""

    def reset_before_rerun(self) -> None:
        self.dismiss_modals(IMPORT_DIALOG)

    # ── files ────────────────────────────────────────────────────────────────
    def _library_path(self) -> Path:
        return Path(self.config_dir) / AUTOMATIONS_FILE

    def _write_library(self, doc: dict[str, Any]) -> None:
        self._library_path().write_text(json.dumps(doc, indent=2), encoding="utf-8")

    def _stored(self) -> dict[str, Any]:
        try:
            return json.loads(self._library_path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    # ── Settings ▸ Import & migration ────────────────────────────────────────
    def _open_files_settings(self) -> None:
        self.show_automations()
        self.driver.click(TOOLBAR_MENU)
        self.wait(lambda: self.driver.exists(FILES_ENTRY), what="the toolbar's '…' menu")
        self.driver.click(FILES_ENTRY)
        self.wait(lambda: self.driver.exists(IMPORT_BUTTON), what="the import settings")

    def _seed_and_export(self) -> tuple[str, Path]:
        """Seed the library, Export all through Settings; return the tag and the file."""
        tag = uuid.uuid4().hex[:8]
        self.restart_app(between=lambda: self._write_library(seed_doc(tag)))
        self.show_automations()
        names = {label: f"{label} {tag}" for label in PLACES}
        self.wait(
            lambda: placement(
                self.driver.get_state("automations"),
                self.driver.get_state("automationFolders"),
                names,
            )
            == PLACES,
            what="the seeded library to load",
        )
        exported = Path(self.config_dir) / f"export-folders-{tag}.json"
        self._open_files_settings()
        self.driver.stub_native_dialog("save", exported)
        self.driver.click(EXPORT_BUTTON)
        # The picker opens with everything ticked (#8203): Export writes it all.
        self.wait(lambda: self.driver.exists(EXPORT_SUBMIT), what="the export picker")
        self.driver.click(EXPORT_SUBMIT)
        self.wait(
            lambda: exported.exists() and exported.stat().st_size > 0,
            what="the exported file",
        )
        problems = export_problems(exported.read_text(encoding="utf-8"), tag)
        assert not problems, problems
        return tag, exported

    def _import(self, path: Path) -> None:
        self._open_files_settings()
        self.driver.stub_native_dialog("open", path)
        self.driver.click(IMPORT_BUTTON)
        self.wait(lambda: self.driver.exists(IMPORT_DIALOG), what="the import dialog")

    def _close_import(self) -> None:
        self.driver.click(IMPORT_CLOSE)
        self.wait(lambda: not self.driver.exists(IMPORT_DIALOG), what="the dialog to close")

    def _entry(self, name: str) -> str:
        testid = f"automation-import-entry-{name}"
        return self.driver.get_text(testid) if self.driver.exists(testid) else ""

    # ── checks ───────────────────────────────────────────────────────────────
    def _expect_store(self, tag: str) -> None:
        """Folders, nesting, empty folders and placement in the store and on disk."""
        names = {label: f"{label} {tag}" for label in PLACES}
        self.wait(
            lambda: sorted(set(all_paths(self.driver.get_state("automationFolders"))))
            == sorted(FOLDER_PATHS)
            and placement(
                self.driver.get_state("automations"),
                self.driver.get_state("automationFolders"),
                names,
            )
            == PLACES,
            what="the imported folders and automations in the store",
        )
        paths = all_paths(self.driver.get_state("automationFolders"))
        assert len(paths) == len(set(paths)), f"a folder was made twice: {paths}"
        self.wait(
            lambda: sorted(all_paths(self._stored().get("folders"))) == sorted(FOLDER_PATHS)
            and placement(
                self._stored().get("automations"), self._stored().get("folders"), names
            )
            == PLACES,
            what=f"{AUTOMATIONS_FILE} to store the folders and placement",
        )

    def _top(self, testid: str) -> float:
        rect = self.driver.measure_element(testid).get("rect") or {}
        return float(rect.get("y", -1))

    def _expect_rendered(self, tag: str) -> None:
        """Each folder renders at its level, each automation indented below its folder."""
        self.show_automations()
        folders = self.driver.get_state("automationFolders") or []
        automations = self.driver.get_state("automations") or []
        problems: list[str] = []
        for folder in folders:
            path = path_of(folders, folder["id"])
            if path not in FOLDER_PATHS:
                continue
            row = f"folder-toggle-{folder['id']}"
            self.wait(lambda: self.driver.exists(row), what=f"the folder row {path}")
            level = self.driver.get_attribute(row, "aria-level")
            if level != str(len(path)):
                problems.append(f"folder {path} renders at level {level}")
            label = self.driver.get_text(f"{row}-label")
            if label.strip() != folder["name"]:
                problems.append(f"folder {path} renders as {label!r}")
            parent = folder.get("parentId")
            if parent and self._top(row) <= self._top(f"folder-toggle-{parent}"):
                problems.append(f"folder {path} is not below its parent")
        for label, place in PLACES.items():
            found = next((a for a in automations if a["name"] == f"{label} {tag}"), None)
            assert found is not None, f"'{label}' is not in the store"
            row = f"automation-item-{found['id']}"
            self.wait(lambda: self.driver.exists(row), what=f"the row of '{label}'")
            indent = indent_px(self.driver.get_attribute(row, "style"))
            if indent != item_indent(len(place)):
                problems.append(
                    f"'{label}' is indented {indent}px, not {item_indent(len(place))}px"
                )
            folder_id = found.get("folderId")
            if folder_id and self._top(row) <= self._top(f"folder-toggle-{folder_id}"):
                problems.append(f"'{label}' is not below its folder {place}")
        assert not problems, problems

    # ── journeys ─────────────────────────────────────────────────────────────
    def test_export_then_import_keeps_the_folders(self):
        tag, exported = self._seed_and_export()

        # Wipe the library: no automations, no folders.
        self.restart_app(between=lambda: self._write_library(library_doc([], [])))
        self.show_automations()
        self.wait(
            lambda: not self.driver.get_state("automationFolders")
            and not self.driver.get_state("automations"),
            what="the wiped library",
        )

        self._import(exported)
        ship, loose = self._entry(f"Ship {tag}"), self._entry(f"Loose {tag}")
        assert "into the folder “Deploy / Prod”" in ship, ship
        assert "into the folder" not in loose, loose
        self._close_import()

        self._expect_store(tag)
        self._expect_rendered(tag)

    def test_import_reuses_a_folder_that_exists(self):
        tag, exported = self._seed_and_export()

        # A library with a Deploy folder of its own, holding its own automation.
        own_folder, own = f"mine-deploy-{tag}", f"mine-{tag}"
        library = library_doc(
            [automation_record(own, f"Mine {tag}", own_folder)],
            [folder_record(own_folder, "Deploy", None)],
        )
        self.restart_app(between=lambda: self._write_library(library))
        self.show_automations()
        self.wait(
            lambda: all_paths(self.driver.get_state("automationFolders")) == [("Deploy",)],
            what="the library with its own Deploy folder",
        )

        self._import(exported)
        ship = self._entry(f"Ship {tag}")
        assert "into the folder “Deploy / Prod”" in ship, ship  # unbound: seeded folder names
        self._close_import()

        self._expect_store(tag)
        folders = self.driver.get_state("automationFolders") or []
        deploys = [f for f in folders if f["name"] == "Deploy" and not f.get("parentId")]
        assert [f["id"] for f in deploys] == [own_folder], (
            f"the import made another Deploy folder: {deploys}"
        )
        for folder in folders:
            if folder["name"] in ("Prod", "Staging"):
                assert folder.get("parentId") == own_folder, (
                    f"{folder['name']} is not in the existing Deploy: {folder}"
                )
        mine = next(
            (a for a in self.driver.get_state("automations") or [] if a["id"] == own), None
        )
        assert mine is not None and mine.get("folderId") == own_folder, mine
        self._expect_rendered(tag)


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_the_seed_holds_every_place_and_folder():
    doc = seed_doc("t")
    names = {label: f"{label} t" for label in PLACES}
    assert placement(doc["automations"], doc["folders"], names) == PLACES
    assert set(all_paths(doc["folders"])) == FOLDER_PATHS
    assert doc["version"] == AUTOMATIONS_VERSION
    # The empty folders hold nothing.
    used = {a.get("folderId") for a in doc["automations"]}
    assert "f-staging-t" not in used and "f-archive-t" not in used


def test_seeds_are_unique_per_tag():
    a, b = seed_doc("a"), seed_doc("b")
    ids = lambda d: {x["id"] for x in d["automations"] + d["folders"]}  # noqa: E731
    assert not ids(a) & ids(b)


def test_path_of_walks_up_and_survives_a_loop():
    folders = [folder_record("p", "P", None), folder_record("c", "C", "p")]
    assert path_of(folders, "c") == ("P", "C")
    assert path_of(folders, None) == ()
    assert path_of(folders, "gone") == ()
    loop = [folder_record("x", "X", "y"), folder_record("y", "Y", "x")]
    assert len(path_of(loop, "x")) == 2


def test_all_paths_keeps_duplicates():
    folders = [folder_record("a", "Deploy", None), folder_record("b", "Deploy", None)]
    assert all_paths(folders) == [("Deploy",), ("Deploy",)]
    assert all_paths(None) == []


def test_placement_reports_missing_automations():
    assert placement([], [], {"Ship": "Ship t"}) == {"Ship": None}
    assert placement(None, None, {}) == {}


def _export(tag: str, **over: Any) -> str:
    doc = {
        "version": 1,
        "folders": [list(p) for p in sorted(FOLDER_PATHS)],
        "automations": [
            {"name": f"Ship {tag}", "folderPath": ["Deploy", "Prod"]},
            {"name": f"Build {tag}", "folderPath": ["Deploy"]},
            {"name": f"Loose {tag}"},
        ],
        **over,
    }
    return json.dumps(doc)


def test_export_grade():
    assert export_problems(_export("t"), "t") == []
    assert export_problems("{", "t") != []
    no_empty = _export("t", folders=[["Deploy"], ["Deploy", "Prod"]])
    assert export_problems(no_empty, "t") != []
    flat = _export("t", automations=[{"name": "Ship t"}, {"name": "Build t", "folderId": "x"}])
    problems = export_problems(flat, "t")
    assert "'Ship' is exported in (), not ('Deploy', 'Prod')" in problems
    assert "'Build' carries this library's folder id" in problems
    assert "'Loose' is not in the export" in problems


def test_indents():
    assert indent_px("padding-left: 60px;") == 60
    assert indent_px(None) == 0
    assert indent_px("color: red") == 0
    assert item_indent(0) == 8
    assert item_indent(1) == 44
    assert item_indent(2) == 60
