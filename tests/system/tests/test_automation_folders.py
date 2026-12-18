"""Automation folders in the real app (#7989, from #7907).

#7907 gave the Automations list the folders of the Connections tree. Component,
store and Rust persistence tests and a visual spec cover them; this suite drives
the built app through one journey and checks the store, the rendered rows and
``automations.json`` after each step:

1. **New ▸ Folder** creates a folder (the inline name input).
2. Dragging an automation onto the folder row puts it in; the row shows the
   drop highlight (``ui-row--drop-over``) while held.
3. Clicking the folder row closes it (its rows go, the count shows) and opens it.
4. **F2** on the folder row renames it in place; Enter commits.
5. The row menu's **Move to folder ▸ <folder>** puts the second automation in.
6. The folder, its name, both automations in it and its closed state survive
   a restart.
7. The row menu's **Move to folder ▸ Top level** takes one automation out.
8. Deleting the folder asks first (the shared confirm), **Undo** brings it back;
   deleted again and past the undo window, it is gone and its automation is at
   the top level, also after a second restart.

Two automations are seeded while the app is down, as in #7978's reorder suite.
The pure helpers are tested app-free at the bottom of the file. Marked
``integration``: the live class needs the built test-bridge app.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import (
    AutomationSidebarUi,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    folder_toggle_testid,
)
from termihub_harness.ui.automation_sidebar import NEW_BUTTON, TOOLBAR_OVERFLOW

#: ``AutomationStore::CURRENT_VERSION`` (``automations/store.rs``).
AUTOMATIONS_VERSION = "1"
STORE_FILE = "automations.json"
STAMP = "2026-01-01T00:00:00+00:00"

NEW_FOLDER = "automation-new-folder"
NAME_INPUT = "inline-folder-name-input"
NAME_CONFIRM = "inline-folder-confirm"
CTX_FOLDER_DELETE = "context-folder-delete"
CONFIRM_DIALOG = "confirm-delete-dialog"
CONFIRM_DELETE = "confirm-delete-confirm"
UNDO_TOAST = "folder-delete-undo-toast"
#: ``showUndoToast`` tags the toast's button ``<toast testid>-undo``.
UNDO = f"{UNDO_TOAST}-undo"
#: How long a delete stays undoable (``UNDO_WINDOW_MS``, utils/undoableDelete.ts).
UNDO_WINDOW_S = 10.0
#: The class a folder row shows while a drag it takes is over it: the shared
#: move-into look of every row (#7993, ``dropTargetClassName`` in useListReorder.ts).
DROP_OVER = "ui-row--drop-over"
#: The row copy that follows the pointer during a drag (``AutomationSidebar.tsx``).
DRAG_PREVIEW = "automation-drag-preview"


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(tag: str) -> tuple[str, str]:
    """The ids of the two seeded automations, unique per ``tag``."""
    return f"afold-{tag}-a", f"afold-{tag}-b"


def automations_doc(ids: tuple[str, ...], names: tuple[str, ...]) -> dict[str, Any]:
    """``automations.json`` with one top-level send-command automation per id."""
    return {
        "version": AUTOMATIONS_VERSION,
        "automations": [
            {
                "id": item_id,
                "name": name,
                "steps": [{"kind": "send-command", "command": f"echo {item_id}"}],
                "triggers": [],
                "createdAt": STAMP,
                "updatedAt": STAMP,
            }
            for item_id, name in zip(ids, names)
        ],
    }


def folder_named(folders: Any, name: str) -> Optional[dict[str, Any]]:
    """The folder called ``name`` in a folder list, or ``None``."""
    if not isinstance(folders, list):
        return None
    return next(
        (f for f in folders if isinstance(f, dict) and f.get("name") == name), None
    )


def folder_by_id(folders: Any, folder_id: str) -> Optional[dict[str, Any]]:
    """The folder with ``folder_id`` in a folder list, or ``None``."""
    if not isinstance(folders, list):
        return None
    return next(
        (f for f in folders if isinstance(f, dict) and f.get("id") == folder_id), None
    )


def membership(automations: Any, ids: tuple[str, ...]) -> dict[str, Optional[str]]:
    """``{id: folderId or None}`` for the ``ids`` found in an automation list."""
    if not isinstance(automations, list):
        return {}
    return {
        a["id"]: a.get("folderId") or None
        for a in automations
        if isinstance(a, dict) and a.get("id") in ids
    }


def has_drop_over(observed: Any, row: str) -> bool:
    """Whether ``row`` showed the drop highlight in a ``drag_to(observe=…)`` snapshot."""
    snap = (observed or {}).get(row) or {}
    classes = (snap.get("attributes") or {}).get("class") or ""
    return bool(snap.get("exists")) and DROP_OVER in classes.split()


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestAutomationFolders(AutomationSidebarUi, ConnectionsUi, SidebarUi, SystemTest):
    """Create, fill, close, rename, empty and delete a folder; it all persists."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a menu or the confirm open; the next reseeds.
        self.driver.close_menus()

    # ── seeding and reading ──────────────────────────────────────────────────
    def _seed(self) -> tuple[tuple[str, str], tuple[str, str]]:
        """Two top-level automations written while the app is down."""
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids(tag)
        names = (f"Fold A {tag}", f"Fold B {tag}")

        def write() -> None:
            (Path(self.config_dir) / STORE_FILE).write_text(
                json.dumps(automations_doc(ids, names), indent=2), encoding="utf-8"
            )

        self.restart_app(between=write)
        return ids, names

    def _file(self) -> dict[str, Any]:
        try:
            doc = json.loads(
                (Path(self.config_dir) / STORE_FILE).read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return {}
        return doc if isinstance(doc, dict) else {}

    def _store_folder(self, folder_id: str) -> Optional[dict[str, Any]]:
        return folder_by_id(self.driver.get_state("automationFolders"), folder_id)

    def _file_folder(self, folder_id: str) -> Optional[dict[str, Any]]:
        return folder_by_id(self._file().get("folders"), folder_id)

    def _expect_members(
        self, ids: tuple[str, str], expected: dict[str, Optional[str]], after: str
    ) -> None:
        """The store and the file both put ``ids`` in the ``expected`` folders."""
        self.wait(
            lambda: membership(self.driver.get_state("automations"), ids) == expected,
            what=f"the store to hold the folders {expected} after {after}",
        )
        self.wait(
            lambda: membership(self._file().get("automations"), ids) == expected,
            what=f"{STORE_FILE} to hold the folders {expected} after {after}",
        )

    def _expect_folder(self, folder_id: str, after: str, **fields: Any) -> None:
        """The store and the file both show the folder with ``fields``."""

        def matches(folder: Optional[dict[str, Any]]) -> bool:
            return folder is not None and all(
                folder.get(k) == v for k, v in fields.items()
            )

        self.wait(
            lambda: matches(self._store_folder(folder_id)),
            what=f"the store's folder {fields} after {after}",
        )
        self.wait(
            lambda: matches(self._file_folder(folder_id)),
            what=f"{STORE_FILE}'s folder {fields} after {after}",
        )

    def _expanded(self, folder_id: str) -> bool:
        return (
            self.driver.get_attribute(folder_toggle_testid(folder_id), "aria-expanded")
            == "true"
        )

    def _rows_shown(self, ids: tuple[str, ...], shown: bool, after: str) -> None:
        for item_id in ids:
            row = f"automation-item-{item_id}"
            self.wait(
                lambda r=row: self.driver.exists(r) == shown,
                what=f"the row {row} to {'show' if shown else 'hide'} after {after}",
            )

    # ── gestures ─────────────────────────────────────────────────────────────
    def _create_folder(self, name: str) -> str:
        """New ▸ Folder, type ``name``, confirm; the new folder's id."""
        self.show_automations()
        self.invoke_toolbar_action(NEW_BUTTON, overflow=TOOLBAR_OVERFLOW)
        self.wait(lambda: self.driver.exists(NEW_FOLDER), what="New ▸ Folder")
        self.driver.click(NEW_FOLDER)
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="the folder name input")
        self.driver.type(NAME_INPUT, name)
        self.driver.click(NAME_CONFIRM)
        folder = self.wait(
            lambda: folder_named(self.driver.get_state("automationFolders"), name),
            what=f"the folder {name!r} in the store",
        )
        return str(folder["id"])

    def _toggle(self, folder_id: str, expanded: bool) -> None:
        """Click the folder row until it is ``expanded`` (one click from the other state)."""
        row = folder_toggle_testid(folder_id)
        self.wait(lambda: self.driver.exists(row), what=f"the folder row {row}")
        if self._expanded(folder_id) != expanded:
            self.driver.click(row)
        self.wait(
            lambda: self._expanded(folder_id) == expanded,
            what=f"the folder to {'open' if expanded else 'close'}",
        )

    def _move_with_menu(self, item_id: str, target: Optional[str]) -> None:
        """Row "…" ▸ Move to folder ▸ ``target`` (``None`` = Top level)."""
        prefix = f"automation-menu-move-folder-{item_id}"
        entry = f"{prefix}-{target}" if target else f"{prefix}-root"
        self.automation_menu(item_id, "move-folder")
        try:
            self.wait(
                lambda: self.driver.exists(entry),
                what=f"the Move to folder entry {entry}",
            )
            self.driver.click(entry)
        finally:
            self.driver.close_menus()

    def _rename_with_f2(self, folder_id: str, name: str) -> None:
        row = folder_toggle_testid(folder_id)
        self.driver.press_key("F2", row)
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="F2 to start the rename")
        self.driver.type(NAME_INPUT, name)
        self.driver.press_key("Enter", NAME_INPUT)
        self.wait(
            lambda: not self.driver.exists(NAME_INPUT), what="Enter to end the rename"
        )
        self.wait(lambda: self.driver.exists(row), what="the renamed folder row")

    def _confirm_delete(self, folder_id: str, name: str) -> None:
        """Row menu ▸ Delete; the shared confirm names the folder; confirm."""
        self.folder_context_action(folder_id, CTX_FOLDER_DELETE)
        self.wait(lambda: self.driver.exists(CONFIRM_DIALOG), what="the delete confirm")
        text = self.driver.get_text(CONFIRM_DIALOG) or ""
        assert name in text, f"the delete confirm does not name the folder: {text!r}"
        self.driver.click(CONFIRM_DELETE)
        self.wait(
            lambda: not self.driver.exists(folder_toggle_testid(folder_id)),
            what="the folder row to go",
        )

    # ── the journey ──────────────────────────────────────────────────────────
    def test_folder_journey_survives_restarts(self):
        ids, _names = self._seed()
        first, second = ids
        self.show_automations()
        self._rows_shown(ids, True, "the seed")
        self._expect_members(ids, {first: None, second: None}, "the seed")

        # 1. New ▸ Folder.
        name = f"Ops {uuid.uuid4().hex[:6]}"
        folder_id = self._create_folder(name)
        row = folder_toggle_testid(folder_id)
        self.wait(lambda: self.driver.exists(row), what="the new folder row")
        self._expect_folder(
            folder_id, "New ▸ Folder", name=name, parentId=None, isExpanded=True
        )

        # 2. Drag the first automation onto the folder row: it goes in.
        observed = self.driver.drag_to(f"automation-item-{first}", row, observe=[row])
        assert has_drop_over(observed, row), (
            f"the folder row showed no drop highlight ({DROP_OVER}) while an "
            f"automation was dragged over it: {observed!r}"
        )
        self._expect_members(
            ids, {first: folder_id, second: None}, "a drag into the folder"
        )
        # The drag preview animates back after the drop and covers the row.
        self.wait(
            lambda: not self.driver.exists(DRAG_PREVIEW),
            what="the drag preview to go after the drop",
        )

        # 3. Close and open the folder: its row goes and comes back.
        self._toggle(folder_id, False)
        self._rows_shown((first,), False, "closing the folder")
        self._rows_shown((second,), True, "closing the folder")
        self.wait(
            lambda: (self.driver.get_text(f"{row}-count") or "").strip() == "1",
            what="the closed folder to count one automation",
        )
        self._expect_folder(folder_id, "closing the folder", isExpanded=False)
        self._toggle(folder_id, True)
        self._rows_shown((first,), True, "opening the folder")
        self._expect_folder(folder_id, "opening the folder", isExpanded=True)

        # 4. F2 renames it in place.
        renamed = f"{name} renamed"
        self._rename_with_f2(folder_id, renamed)
        self._expect_folder(folder_id, "F2", name=renamed)

        # 5. Row menu ▸ Move to folder puts the second one in.
        self._move_with_menu(second, folder_id)
        self._expect_members(
            ids, {first: folder_id, second: folder_id}, "Move to folder"
        )

        # 6. Closed, it survives a restart: name, members and closed state.
        self._toggle(folder_id, False)
        self._expect_folder(folder_id, "closing it again", isExpanded=False)
        self.restart_app()
        self.show_automations()
        self.wait(
            lambda: self.driver.exists(row), what="the folder row after a restart"
        )
        self._expect_folder(
            folder_id, "a restart", name=renamed, parentId=None, isExpanded=False
        )
        assert not self._expanded(folder_id), "the folder came back open"
        self._expect_members(ids, {first: folder_id, second: folder_id}, "a restart")
        self._rows_shown(ids, False, "a restart")
        self.wait(
            lambda: (self.driver.get_text(f"{row}-count") or "").strip() == "2",
            what="the closed folder to count two automations",
        )

        # 7. Row menu ▸ Move to folder ▸ Top level takes the first one out.
        self._toggle(folder_id, True)
        self._rows_shown(ids, True, "opening the folder after the restart")
        self._move_with_menu(first, None)
        self._expect_members(ids, {first: None, second: folder_id}, "Move to Top level")

        # 8. Delete asks first; Undo brings the folder back.
        self._confirm_delete(folder_id, renamed)
        self.wait(lambda: self.driver.exists(UNDO), what="the Undo toast")
        self.driver.click(UNDO)
        self.wait(
            lambda: self.driver.exists(row), what="Undo to bring the folder row back"
        )
        self._rows_shown((second,), True, "the undo")

        # Deleted again and left past the undo window: it is gone for good and
        # its automation moved up to the top level.
        self._confirm_delete(folder_id, renamed)
        self.wait(
            lambda: self._store_folder(folder_id) is None,
            timeout=UNDO_WINDOW_S + 20,
            what="the delete to be stored once the undo window ends",
        )
        self.wait(
            lambda: self._file_folder(folder_id) is None, what="the folder off disk"
        )
        self._expect_members(ids, {first: None, second: None}, "the delete")
        self._rows_shown(ids, True, "the delete")

        # 9. The delete survives a restart too.
        self.restart_app()
        self.show_automations()
        self._rows_shown(ids, True, "the second restart")
        assert not self.driver.exists(row), (
            "the deleted folder came back after a restart"
        )
        assert self._store_folder(folder_id) is None
        self._expect_members(ids, {first: None, second: None}, "the second restart")


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_seed_ids_are_unique_per_tag():
    assert len(set(seed_ids("a"))) == 2
    assert not set(seed_ids("a")) & set(seed_ids("b"))


def test_the_seed_document_is_top_level_only():
    ids = seed_ids("x")
    doc = automations_doc(ids, ("A", "B"))
    assert doc["version"] == AUTOMATIONS_VERSION
    assert "folders" not in doc
    assert [a["id"] for a in doc["automations"]] == list(ids)
    assert membership(doc["automations"], ids) == {ids[0]: None, ids[1]: None}


def test_folder_lookups():
    folders = [{"id": "f1", "name": "Ops"}, "junk", {"id": "f2", "name": "Dev"}]
    assert folder_named(folders, "Dev") == {"id": "f2", "name": "Dev"}
    assert folder_named(folders, "None") is None
    assert folder_named(None, "Ops") is None
    assert folder_by_id(folders, "f1") == {"id": "f1", "name": "Ops"}
    assert folder_by_id({"not": "a list"}, "f1") is None


def test_membership_reads_folder_ids_and_skips_others():
    items = [
        {"id": "a", "folderId": "f1"},
        {"id": "b"},
        {"id": "c", "folderId": None},
        {"id": "other", "folderId": "f1"},
        "junk",
    ]
    assert membership(items, ("a", "b", "c")) == {"a": "f1", "b": None, "c": None}
    assert membership(None, ("a",)) == {}


def test_the_drop_highlight_is_read_from_the_class():
    row = "folder-toggle-f1"
    seen = {
        row: {
            "exists": True,
            "attributes": {"class": f"connection-tree__folder {DROP_OVER}"},
        }
    }
    assert has_drop_over(seen, row)
    assert not has_drop_over({row: {"exists": True, "attributes": {"class": "x"}}}, row)
    assert not has_drop_over({row: {"exists": False, "attributes": {}}}, row)
    assert not has_drop_over(None, row)
