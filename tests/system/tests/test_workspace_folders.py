"""Workspace folders in the real app (#9419).

Workspaces was the one curated list without folders. #9419 gave it the shared
folder tree of Connections, Automations and Services. Rust, store, sidebar and
visual tests cover the parts; this suite drives the built app and checks the
store, the rendered rows and ``workspaces.json`` after each step:

1. A file from before folders (schema v2, no ``folders``, no ``folderId``)
   loads with every workspace at the top level and is rewritten as the
   current version, losing nothing.
2. The toolbar's **…** ▸ **New folder** creates a folder; the row menu's
   **Move to folder** puts a workspace in it. Both are stored.
3. The workspace launches from inside its folder: it becomes the active
   workspace, and the folder, closed, carries the "contains the active
   workspace" cue.
4. Folders, contents and the closed state survive a restart.

Seeds are written while the app is down. The pure helpers are tested app-free
at the bottom of the file. Marked ``integration``: the live class needs the
built test-bridge app.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import SidebarUi, SystemTest
from termihub_harness.store_versions import current_store_version

WORKSPACES_FILE = "workspaces.json"
#: The schema before folders (``WorkspaceStore`` v2, ``workspace/config.rs``).
VERSION_BEFORE_FOLDERS = "2"
WORKSPACES_VIEW = "activity-bar-workspaces"
TOOLBAR_OVERFLOW = "workspace-toolbar-overflow"
NEW_FOLDER = "workspace-new-folder"
NAME_INPUT = "inline-folder-name-input"
NAME_CONFIRM = "inline-folder-confirm"
CONFIRM_LAUNCH_DIALOG = "confirm-launch-workspace-dialog"
#: The launch confirm's "Launch" (replace the open tabs), beside "Open in new window".
CONFIRM_LAUNCH = "confirm-launch-workspace-alternate"
CONTAINS_ACTIVE_CLASS = "connection-tree__folder--contains-active"


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(tag: str, count: int) -> list[str]:
    """``count`` workspace ids for one journey, unique per ``tag``."""
    return [f"wsfold-{tag}-{i}" for i in range(count)]


def workspace_entry(item_id: str, name: str) -> dict[str, Any]:
    """A stored workspace with one local-shell tab, as a v2 build wrote it."""
    return {
        "id": item_id,
        "name": name,
        "tabGroups": [
            {
                "name": "Main",
                "layout": {
                    "type": "leaf",
                    "tabs": [
                        {
                            "inlineConfig": {"type": "local", "config": {}},
                            "title": f"{name} shell",
                        }
                    ],
                },
            }
        ],
    }


def workspaces_doc_before_folders(entries: list[dict[str, Any]]) -> dict[str, Any]:
    """``workspaces.json`` as a build before #9419 wrote it."""
    return {"version": VERSION_BEFORE_FOLDERS, "workspaces": entries}


def folder_named(folders: Any, name: str) -> Optional[dict[str, Any]]:
    """The folder called ``name`` in a folder list, or ``None``."""
    if not isinstance(folders, list):
        return None
    return next(
        (f for f in folders if isinstance(f, dict) and f.get("name") == name), None
    )


def membership(items: Any, ids: list[str]) -> dict[str, Optional[str]]:
    """``{id: folderId or None}`` for the ``ids`` found in a workspace list."""
    if not isinstance(items, list):
        return {}
    return {
        item["id"]: item.get("folderId") or None
        for item in items
        if isinstance(item, dict) and item.get("id") in ids
    }


def workspace_shapes(doc: Any) -> list[tuple[str, str, list[str]]]:
    """Each stored workspace's id, name and tab titles, in order: what a
    migration must keep (the Rust tests check the file byte for byte)."""
    workspaces = doc.get("workspaces") if isinstance(doc, dict) else None
    if not isinstance(workspaces, list):
        return []
    shapes = []
    for ws in workspaces:
        if not isinstance(ws, dict):
            continue
        titles = [
            str(tab.get("title"))
            for group in ws.get("tabGroups") or []
            for tab in (group.get("layout") or {}).get("tabs") or []
        ]
        shapes.append((str(ws.get("id")), str(ws.get("name")), titles))
    return shapes


def row_testid(item_id: str) -> str:
    """A workspace row (``workspace-item-<id>``)."""
    return f"workspace-item-{item_id}"


def more_testid(item_id: str) -> str:
    """A workspace row's "…" button."""
    return f"workspace-more-{item_id}"


def move_folder_testid(item_id: str, folder_id: Optional[str] = None) -> str:
    """The row menu's Move to folder trigger, or its entry for ``folder_id``."""
    base = f"workspace-menu-move-folder-{item_id}"
    return base if folder_id is None else f"{base}-{folder_id}"


def folder_row_testid(folder_id: str) -> str:
    """A workspace folder row (``workspace-folder-toggle-<id>``)."""
    return f"workspace-folder-toggle-{folder_id}"


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestWorkspaceFolders(SidebarUi, SystemTest):
    """Migrate, file a workspace in a folder, launch it from there, restart."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a menu or the launch confirm open.
        self.driver.close_menus()

    # ── seeding and reading ──────────────────────────────────────────────────
    def _seed(self) -> tuple[list[str], list[str], dict[str, Any]]:
        """Two workspaces in a v2 file, written while the app is down."""
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids(tag, 2)
        names = [f"acme-prod {tag}", f"home {tag}"]
        doc = workspaces_doc_before_folders(
            [workspace_entry(i, n) for i, n in zip(ids, names)]
        )

        def write() -> None:
            (Path(self.config_dir) / WORKSPACES_FILE).write_text(
                json.dumps(doc, indent=2), encoding="utf-8"
            )

        self.restart_app(between=write)
        self._ensure_sidebar("workspaces", WORKSPACES_VIEW)
        return ids, names, doc

    def _file(self) -> dict[str, Any]:
        try:
            doc = json.loads(
                (Path(self.config_dir) / WORKSPACES_FILE).read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return {}
        return doc if isinstance(doc, dict) else {}

    def _expect_members(
        self, ids: list[str], expected: dict[str, Optional[str]], after: str
    ) -> None:
        """The store and the file both put ``ids`` in the ``expected`` folders."""
        self.wait(
            lambda: membership(self.driver.get_state("workspaces"), ids) == expected,
            what=f"the store to file the workspaces as {expected} after {after}",
        )
        self.wait(
            lambda: membership(self._file().get("workspaces"), ids) == expected,
            what=f"{WORKSPACES_FILE} to file them as {expected} after {after}",
        )

    def _expanded(self, folder_id: str) -> bool:
        return (
            self.driver.get_attribute(folder_row_testid(folder_id), "aria-expanded")
            == "true"
        )

    def _toggle(self, folder_id: str, expanded: bool) -> None:
        row = folder_row_testid(folder_id)
        self.wait(lambda: self.driver.exists(row), what=f"the folder row {row}")
        if self._expanded(folder_id) != expanded:
            self.driver.click(row)
        self.wait(
            lambda: self._expanded(folder_id) == expanded,
            what=f"the folder to {'open' if expanded else 'close'}",
        )

    def _cue_shown(self, folder_id: str) -> bool:
        classes = self.driver.get_attribute(folder_row_testid(folder_id), "class") or ""
        return CONTAINS_ACTIVE_CLASS in classes

    # ── gestures ─────────────────────────────────────────────────────────────
    def _create_folder(self, name: str) -> str:
        """The toolbar's "…" ▸ New folder, named ``name``; the folder's id."""
        self.invoke_toolbar_action(NEW_FOLDER, overflow=TOOLBAR_OVERFLOW)
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="the folder name input")
        self.driver.type(NAME_INPUT, name)
        self.driver.click(NAME_CONFIRM)
        folder = self.wait(
            lambda: folder_named(self.driver.get_state("workspaceFolders"), name),
            what=f"the folder {name!r} in the store",
        )
        return str(folder["id"])

    def _move_to_folder(self, item_id: str, folder_id: str) -> None:
        """Row "…" ▸ Move to folder ▸ ``folder_id``."""
        row, more = row_testid(item_id), more_testid(item_id)
        self.wait(lambda: self.driver.exists(row), what=f"the row {row}")
        # "…" only shows on a hovered, focused or selected row.
        self.driver.force_hover(row)
        try:
            self.wait(lambda: self.driver.exists(more), what=f'the "…" button of {row}')
            self.driver.click(more)
            for entry in (
                move_folder_testid(item_id),
                move_folder_testid(item_id, folder_id),
            ):
                self.wait(
                    lambda e=entry: self.driver.exists(e),
                    what=f"the menu entry {entry}",
                )
                self.driver.click(entry)
        finally:
            self.driver.force_hover(None)
            self.driver.close_menus()

    def _launch(self, item_id: str, name: str) -> None:
        """Launch the workspace from its row; confirm when asked."""
        launch = f"workspace-launch-{item_id}"
        self.driver.force_hover(row_testid(item_id))
        try:
            self.wait(
                lambda: self.driver.exists(launch), what=f"the Launch button of {name}"
            )
            self.driver.click(launch)
        finally:
            self.driver.force_hover(None)
        self.wait(
            lambda: (
                self.driver.exists(CONFIRM_LAUNCH_DIALOG)
                or self.driver.get_state("activeWorkspaceName") == name
            ),
            what="the launch to start or ask for confirmation",
        )
        if self.driver.exists(CONFIRM_LAUNCH_DIALOG):
            self.driver.click(CONFIRM_LAUNCH)
        self.wait(
            lambda: self.driver.get_state("activeWorkspaceName") == name,
            what=f"{name} to become the active workspace",
        )

    # ── the journey ──────────────────────────────────────────────────────────
    def test_folder_journey_migrates_launches_and_survives_restart(self):
        ids, names, seeded = self._seed()

        # 1. A file from before folders: every workspace at the top level, and
        #    the file is rewritten as the current version without losing data.
        self._expect_members(ids, {ids[0]: None, ids[1]: None}, "loading a v2 file")
        current = str(current_store_version(WORKSPACES_FILE))
        self.wait(
            lambda: self._file().get("version") == current,
            what=f"{WORKSPACES_FILE} to be rewritten as version {current}",
        )
        assert workspace_shapes(self._file()) == workspace_shapes(seeded), (
            "the migration lost a workspace, a name or a tab"
        )

        # 2. New folder, then Move to folder.
        tag = ids[0].split("-")[1]
        folder_id = self._create_folder(f"Acme {tag}")
        self.wait(
            lambda: (
                folder_named(self._file().get("folders"), f"Acme {tag}") is not None
            ),
            what=f"{WORKSPACES_FILE} to store the folder",
        )
        self._move_to_folder(ids[0], folder_id)
        self._expect_members(ids, {ids[0]: folder_id, ids[1]: None}, "Move to folder")
        self.wait(
            lambda: self.driver.get_attribute(row_testid(ids[0]), "aria-level") == "2",
            what="the workspace row to sit inside its folder",
        )

        # 3. Launch it from inside the folder; closed, the folder carries the cue.
        self._launch(ids[0], names[0])
        self.wait(
            lambda: self.driver.exists(f"workspace-active-{ids[0]}"),
            what="the Active mark on the launched workspace's row",
        )
        self._toggle(folder_id, expanded=False)
        self.wait(
            lambda: self._cue_shown(folder_id),
            what="the closed folder to show the contains-the-active-workspace cue",
        )
        self.wait(
            lambda: (
                (folder_named(self._file().get("folders"), f"Acme {tag}") or {}).get(
                    "isExpanded"
                )
                is False
            ),
            what=f"{WORKSPACES_FILE} to remember the folder closed",
        )

        # 4. Everything survives a restart.
        self.restart_app()
        self._ensure_sidebar("workspaces", WORKSPACES_VIEW)
        self._expect_members(ids, {ids[0]: folder_id, ids[1]: None}, "a restart")
        self.wait(
            lambda: self.driver.exists(folder_row_testid(folder_id)),
            what="the folder row after the restart",
        )
        assert not self._expanded(folder_id), "the folder forgot it was closed"
        assert not self.driver.exists(row_testid(ids[0])), (
            "a closed folder shows its row"
        )
        self.delay4user(2, reason="workspace folders after a restart")


# ── App-free tests of the helpers ─────────────────────────────────────────────
def test_seed_ids_are_unique_per_journey():
    assert len(set(seed_ids("a", 3))) == 3
    assert not set(seed_ids("a", 2)) & set(seed_ids("b", 2))


def test_seed_document_is_from_before_folders():
    doc = workspaces_doc_before_folders([workspace_entry("w", "W")])
    assert doc["version"] == VERSION_BEFORE_FOLDERS
    assert "folders" not in doc
    assert all("folderId" not in ws for ws in doc["workspaces"])
    tab = doc["workspaces"][0]["tabGroups"][0]["layout"]["tabs"][0]
    assert tab["inlineConfig"]["type"] == "local"


def test_folder_lookup_and_membership():
    folders = [{"id": "f1", "name": "Acme"}, "junk"]
    assert folder_named(folders, "Acme") == {"id": "f1", "name": "Acme"}
    assert folder_named(None, "Acme") is None
    items = [{"id": "a", "folderId": "f1"}, {"id": "b"}, {"id": "c", "folderId": None}]
    assert membership(items, ["a", "b", "c"]) == {"a": "f1", "b": None, "c": None}
    assert membership(None, ["a"]) == {}


def test_workspace_shapes_name_ids_names_and_tabs():
    doc = workspaces_doc_before_folders([workspace_entry("w", "W")])
    assert workspace_shapes(doc) == [("w", "W", ["W shell"])]
    assert workspace_shapes({"workspaces": ["junk"]}) == []
    assert workspace_shapes(None) == []


def test_test_ids_name_each_row_and_menu_entry():
    assert row_testid("w") == "workspace-item-w"
    assert more_testid("w") == "workspace-more-w"
    assert move_folder_testid("w") == "workspace-menu-move-folder-w"
    assert move_folder_testid("w", "f") == "workspace-menu-move-folder-w-f"
    assert folder_row_testid("f") == "workspace-folder-toggle-f"
