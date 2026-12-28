"""List multi-select in the real app (#9699, from #9685 and #9698).

#9685 let the Automations and Workspaces lists select several rows at once, as
Connections does; #9698 did the same for Services, within one group. Component
tests cover each list; this suite drives the built app through the shared
journey and checks the rendered rows, the store and the store files:

**Automations** (:meth:`TestListMultiSelect.test_automations`) and
**Workspaces** (:meth:`TestListMultiSelect.test_workspaces`):

1. Click the first row, then Shift+Down twice: the count line reads
   "3 selected" and the three rows carry ``aria-selected="true"``.
2. Ctrl/Cmd+Space on the middle row takes it out ("2 selected"); the count
   line's **Clear** empties the selection.
3. Click one row and Ctrl/Cmd+Space another; the row menu's **Move 2 to
   folder ▸ <folder>** files both. The store and the file record their
   ``folderId`` (Automations: also after a restart).
4. The row menu's **Delete 2 …** asks once ("Delete 2 automations?"); after
   **Delete**, one **Undo** brings both back. Deleted again and past the Undo
   window, both are gone from the file.

**Services** (:meth:`TestListMultiSelect.test_services`):

1. Click a tunnel, Shift+Down onto the next: "2 selected"; **Move 2 to
   folder** files both in a tunnel folder (``tunnels.json`` records it).
2. The row menu's **Delete 2 tunnels…** asks once; one **Undo** brings both
   back.
3. Two stopped file servers: the row menu's **Start 2** runs both; **Stop 2**
   asks once ("Stop 2 running services?") and stops both; started again,
   **Restart 2** asks once ("Restart 2 running services?") and both run
   afterwards (#9825, from #9818).
4. Two file servers, one of them running: the bulk delete's confirm names the
   running one ("… is running. Deleting stops it."); one **Undo** brings both
   back and starts the one that ran again. File servers carry this step
   because they run on this computer: a running tunnel would need an SSH
   server.

The bridge's click carries no modifier keys, so the range and the toggle are
the keyboard way (#6838): Shift+Down extends, Ctrl/Cmd+Space toggles. The
menus open by right-click, which leaves the selection as it is. Seeds are
written while the app is down. The pure helpers are tested app-free at the
bottom of the file. Marked ``integration``: the live class needs the built
test-bridge app.
"""

from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import AutomationSidebarUi, SidebarUi, SystemTest
from termihub_harness.store_versions import current_store_version
from termihub_harness.ui.automation_sidebar import NEW_BUTTON, TOOLBAR_OVERFLOW
from termihub_harness.ui.embedded_services import EmbeddedServicesUi, served_folder

STAMP = "2026-01-01T00:00:00+00:00"
#: How long a delete stays undoable (``UNDO_WINDOW_MS``, utils/undoableDelete.ts).
UNDO_WINDOW_S = 10.0

# The shared parts: the folder name input and the delete confirm.
NAME_INPUT = "inline-folder-name-input"
NAME_CONFIRM = "inline-folder-confirm"
CONFIRM_DIALOG = "confirm-delete-dialog"
CONFIRM_DELETE = "confirm-delete-confirm"

# Automations (#9685).
AUTOMATIONS_FILE = "automations.json"
#: ``AutomationStore::CURRENT_VERSION`` (``automations/store.rs``).
AUTOMATIONS_VERSION = "1"
AUTOMATION_NEW_FOLDER = "automation-new-folder"
AUTOMATION_COUNT = "automation-selection-count"
AUTOMATION_CLEAR = "automation-selection-clear"
AUTOMATION_BULK_MOVE = "automation-bulk-move-folder"
AUTOMATION_BULK_DELETE = "automation-bulk-delete"
#: ``showUndoToast`` tags the toast's button ``<toast testid>-undo``.
AUTOMATION_UNDO = "automation-delete-undo-toast-undo"

# Workspaces (#9685).
WORKSPACES_FILE = "workspaces.json"
WORKSPACES_VIEW = "activity-bar-workspaces"
WORKSPACE_TOOLBAR_OVERFLOW = "workspace-toolbar-overflow"
WORKSPACE_NEW_FOLDER = "workspace-new-folder"
WORKSPACE_COUNT = "workspace-selection-count"
WORKSPACE_CLEAR = "workspace-selection-clear"
WORKSPACE_BULK_MOVE = "workspace-bulk-move-folder"
WORKSPACE_BULK_DELETE = "workspace-bulk-delete"
WORKSPACE_UNDO = "workspace-delete-undo-toast-undo"

# Services (#9698).
TUNNELS_FILE = "tunnels.json"
SERVERS_FILE = "embedded_servers.json"
#: ``TunnelStore`` / ``EmbeddedServerStore`` versions, as test_services_order_folders.
TUNNELS_VERSION = "1"
SERVERS_VERSION = "2"
SERVICE_COUNT = "service-selection-count"
TUNNEL_BULK_MOVE = "tunnel-bulk-move-folder"
TUNNEL_BULK_DELETE = "tunnel-bulk-delete"
TUNNEL_UNDO = "tunnel-delete-undo-toast-undo"
SERVER_BULK_DELETE = "server-bulk-delete"
#: The bulk menu's run items (#9818): ``<prefix>-<run id>``.
SERVER_BULK_START = "server-bulk-start"
SERVER_BULK_STOP = "server-bulk-stop"
SERVER_BULK_RESTART = "server-bulk-restart"
#: Stop N / Restart N ask through the Stop all confirm (``ServicesSidebar``).
LIFECYCLE_DIALOG = "confirm-service-lifecycle-dialog"
LIFECYCLE_CONFIRM = "confirm-service-lifecycle-confirm"
SERVER_UNDO = "server-delete-undo-toast-undo"


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(prefix: str, tag: str, count: int) -> list[str]:
    """``count`` ids for one list, unique per ``tag``."""
    return [f"msel-{prefix}-{tag}-{i}" for i in range(count)]


def automations_doc(ids: list[str], names: list[str]) -> dict[str, Any]:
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


def workspace_entry(item_id: str, name: str) -> dict[str, Any]:
    """A stored top-level workspace with one local-shell tab."""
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


def tunnel_entry(item_id: str, name: str) -> dict[str, Any]:
    """A stored local tunnel over a saved connection that does not exist.

    It never starts (no auto start); the missing connection only gives the row
    a reason line, which selection, move and delete do not care about.
    """
    return {
        "id": item_id,
        "name": name,
        "sshConnectionId": "msel-missing",
        "tunnelType": {
            "type": "local",
            "config": {
                "localHost": "127.0.0.1",
                "localPort": 1,
                "remoteHost": "127.0.0.1",
                "remotePort": 1,
            },
        },
        "autoStart": False,
        "reconnectOnDisconnect": False,
    }


def server_entry(item_id: str, name: str, root: str, port: int) -> dict[str, Any]:
    """A stored, stopped HTTP file server on the loopback."""
    return {
        "id": item_id,
        "name": name,
        "serverType": "http",
        "rootDirectory": root,
        "bindHost": "127.0.0.1",
        "port": port,
        "autoStart": False,
        "readOnly": True,
    }


def count_line(count: int) -> str:
    """The count line's words for ``count`` selected rows (``SelectionCountLine``)."""
    return f"{count} selected"


def delete_title(count: int, nouns: str) -> str:
    """A bulk delete's confirm title (``delete.title.many``)."""
    return f"Delete {count} {nouns}?"


def running_sentence(name: str) -> str:
    """What a bulk delete's confirm says of one running service
    (``service.delete.many.running.one``, the name in curly quotes)."""
    return f"“{name}” is running. Deleting stops it."


def run_many_title(kind: str, count: int) -> str:
    """The confirm title of Stop N / Restart N when all of them run
    (``service.confirm.stopAll.title`` / ``service.confirm.restartAll.title``)."""
    verb = {"stop": "Stop", "restart": "Restart"}[kind]
    return f"{verb} {count} running services?"


def toggle_modifiers(platform: str = sys.platform) -> dict[str, bool]:
    """Ctrl/Cmd+Space's modifier: Cmd on macOS, Ctrl elsewhere."""
    return {"meta": True} if platform == "darwin" else {"ctrl": True}


def folder_named(folders: Any, name: str) -> Optional[dict[str, Any]]:
    """The folder called ``name`` in a folder list, or ``None``."""
    if not isinstance(folders, list):
        return None
    return next(
        (f for f in folders if isinstance(f, dict) and f.get("name") == name), None
    )


def membership(items: Any, ids: list[str]) -> dict[str, Optional[str]]:
    """``{id: folderId or None}`` for the ``ids`` found in a list of records."""
    if not isinstance(items, list):
        return {}
    return {
        item["id"]: item.get("folderId") or None
        for item in items
        if isinstance(item, dict) and item.get("id") in ids
    }


def ids_present(items: Any, ids: list[str]) -> list[str]:
    """The ``ids`` found in a list of records, in the order of ``ids``."""
    if not isinstance(items, list):
        return []
    found = {item.get("id") for item in items if isinstance(item, dict)}
    return [i for i in ids if i in found]


def automation_row_testid(item_id: str) -> str:
    """An automation row (``automation-item-<id>``)."""
    return f"automation-item-{item_id}"


def automation_move_entry_testid(folder_id: str) -> str:
    """The bulk menu's Move N to folder entry for ``folder_id``."""
    return f"automation-bulk-move-folder-{folder_id}"


def workspace_row_testid(item_id: str) -> str:
    """A workspace row (``workspace-item-<id>``)."""
    return f"workspace-item-{item_id}"


def workspace_move_entry_testid(folder_id: str) -> str:
    """The bulk menu's Move N to folder entry for ``folder_id``."""
    return f"workspace-bulk-move-folder-{folder_id}"


def tunnel_row_testid(item_id: str) -> str:
    """A tunnel row (``tunnel-item-<id>``)."""
    return f"tunnel-item-{item_id}"


def tunnel_move_entry_testid(folder_id: str) -> str:
    """The bulk menu's Move N to folder entry for ``folder_id``."""
    return f"tunnel-bulk-move-folder-{folder_id}"


def server_row_testid(item_id: str) -> str:
    """A file server row (``server-item-<id>``)."""
    return f"server-item-{item_id}"


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestListMultiSelect(
    AutomationSidebarUi, EmbeddedServicesUi, SidebarUi, SystemTest
):
    """Range, toggle, count, bulk move and bulk delete with one Undo."""

    #: The row whose menu :meth:`_right_click` opened last.
    _menu_row = ""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a menu or the confirm open; the next reseeds.
        self.driver.close_menus()

    # ── files ────────────────────────────────────────────────────────────────
    def _write(self, name: str, doc: dict[str, Any]) -> None:
        (Path(self.config_dir) / name).write_text(
            json.dumps(doc, indent=2), encoding="utf-8"
        )

    def _file(self, name: str) -> dict[str, Any]:
        try:
            doc = json.loads((Path(self.config_dir) / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return doc if isinstance(doc, dict) else {}

    def _expect_members(
        self,
        state_key: str,
        file_name: str,
        list_key: str,
        expected: dict[str, Optional[str]],
        after: str,
    ) -> None:
        """The store and the file both put the ids in the ``expected`` folders."""
        ids = list(expected)
        self.wait(
            lambda: membership(self.driver.get_state(state_key), ids) == expected,
            what=f"the store's {state_key} filed as {expected} after {after}",
        )
        self.wait(
            lambda: membership(self._file(file_name).get(list_key), ids) == expected,
            what=f"{file_name} to file them as {expected} after {after}",
        )

    def _expect_present(
        self,
        state_key: str,
        file_name: str,
        list_key: str,
        ids: list[str],
        expected: list[str],
        after: str,
    ) -> None:
        """The store and the file both hold exactly ``expected`` of ``ids``."""
        self.wait(
            lambda: ids_present(self.driver.get_state(state_key), ids) == expected,
            what=f"the store's {state_key} to hold {expected} after {after}",
        )
        self.wait(
            lambda: ids_present(self._file(file_name).get(list_key), ids) == expected,
            what=f"{file_name} to hold {expected} after {after}",
        )

    # ── selection gestures and reads ─────────────────────────────────────────
    def _select_range(self, rows: list[str]) -> None:
        """Click ``rows[0]``, then Shift+Down onto each next one (neighbours)."""
        self.wait(lambda: self.driver.exists(rows[0]), what=f"the row {rows[0]}")
        self.driver.click(rows[0])
        for previous in rows[:-1]:
            self.driver.press_key("ArrowDown", previous, shift=True)

    def _toggle(self, row: str) -> None:
        """Ctrl/Cmd+Space on ``row``: in or out of the selection."""
        self.driver.press_key(" ", row, **toggle_modifiers())

    def _selected(self, rows: list[str]) -> list[str]:
        return [
            row
            for row in rows
            if self.driver.get_attribute(row, "aria-selected") == "true"
        ]

    def _expect_selection(
        self, count_testid: str, rows: list[str], selected: list[str], after: str
    ) -> None:
        """The count line and the rows' ``aria-selected`` show ``selected``."""
        if len(selected) > 1:
            words = count_line(len(selected))
            self.wait(
                lambda: words in (self.driver.get_text(count_testid) or ""),
                what=f"the count line to read {words!r} after {after}",
            )
        else:
            self.wait(
                lambda: not self.driver.exists(count_testid),
                what=f"the count line to go after {after}",
            )
        self.wait(
            lambda: self._selected(rows) == selected,
            what=f"the rows {selected} (only) to be selected after {after}",
        )

    def _right_click(self, row: str) -> None:
        """Open ``row``'s menu by right-click, which leaves the selection as it is."""
        self._menu_row = row
        self.driver.context_menu(row)

    def _bulk_entry(self, entry: str, label: str) -> None:
        """Check the open menu's ``entry`` reads ``label`` and click it.

        ``entry`` is the only id this helper selects, so the drift guard maps
        each call's constant to the app's catalog. A re-render can close the
        menu before the click; it is opened once more then.
        """

        def shown() -> bool:
            if self.driver.exists(entry):
                return True
            self.driver.context_menu(self._menu_row)
            return self.driver.exists(entry)

        try:
            self.wait(shown, what=f"the bulk menu entry {entry}")
            text = self.driver.get_text(entry) or ""
            assert label in text, f"the bulk menu entry reads {text!r}, not {label!r}"
            self.driver.click(entry)
        except BaseException:
            self.driver.close_menus()
            raise

    def _pick(self, entry: str) -> None:
        """Click ``entry`` of the open submenu; close what is left open."""
        try:
            self.wait(lambda: self.driver.exists(entry), what=f"the menu entry {entry}")
            self.driver.click(entry)
        finally:
            self.driver.close_menus()

    def _confirm(self, says: list[str]) -> None:
        """The delete confirm says each of ``says``; press Delete."""
        self.wait(lambda: self.driver.exists(CONFIRM_DIALOG), what="the delete confirm")
        text = self.driver.get_text(CONFIRM_DIALOG) or ""
        for words in says:
            assert words in text, f"the delete confirm does not say {words!r}: {text!r}"
        self.driver.click(CONFIRM_DELETE)
        self.wait(
            lambda: not self.driver.exists(CONFIRM_DIALOG),
            what="the delete confirm to close",
        )

    def _rows_shown(self, rows: list[str], shown: bool, after: str) -> None:
        for row in rows:
            self.wait(
                lambda r=row: self.driver.exists(r) == shown,
                what=f"the row {row} to {'show' if shown else 'go'} after {after}",
            )

    def _bulk_run(
        self, rows: list[str], entry: str, label: str, asks: Optional[str] = None
    ) -> None:
        """Select ``rows``, pick the bulk menu's run item ``entry`` (``label``).

        With ``asks``, the one Stop all confirm comes up titled so; it is
        answered with its confirm button, which is worded as the item.
        """
        self._select_range(rows)
        self._expect_selection(SERVICE_COUNT, rows, rows, f"a range for {label}")
        self._right_click(rows[0])
        self._bulk_entry(entry, label)
        if asks is None:
            return
        self.wait(
            lambda: self.driver.exists(LIFECYCLE_DIALOG), what=f"the {label} confirm"
        )
        text = self.driver.get_text(LIFECYCLE_DIALOG) or ""
        assert asks in text, f"the {label} confirm does not say {asks!r}: {text!r}"
        self.driver.click(LIFECYCLE_CONFIRM)
        self.wait(
            lambda: not self.driver.exists(LIFECYCLE_DIALOG),
            what=f"the {label} confirm to close",
        )

    def _servers_run(self, server_ids: list[str], running: bool, after: str) -> None:
        for server_id in server_ids:
            self.wait(
                lambda s=server_id: self.server_running(s) == running,
                what=(
                    f"the file server {server_id} to "
                    f"{'run' if running else 'stop'} after {after}"
                ),
            )

    def _undo(self, undo_testid: str) -> None:
        self.wait(lambda: self.driver.exists(undo_testid), what="the Undo toast")
        self.driver.click(undo_testid)

    def _name_folder(self, state_key: str, name: str) -> str:
        """Type ``name`` in the open folder name input, confirm; the folder's id."""
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="the folder name input")
        self.driver.type(NAME_INPUT, name)
        self.driver.click(NAME_CONFIRM)
        folder = self.wait(
            lambda: folder_named(self.driver.get_state(state_key), name),
            what=f"the folder {name!r} in the store's {state_key}",
        )
        return str(folder["id"])

    # ── Automations ──────────────────────────────────────────────────────────
    def test_automations(self):
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids("a", tag, 3)
        names = [f"Multi {letter} {tag}" for letter in "ABC"]
        self.restart_app(
            between=lambda: self._write(AUTOMATIONS_FILE, automations_doc(ids, names))
        )
        self.show_automations()
        first, middle, last = (automation_row_testid(i) for i in ids)
        rows = [first, middle, last]
        self._rows_shown(rows, True, "the seed")

        # The folder the selection moves to, made first: New ▸ Folder.
        self.invoke_toolbar_action(NEW_BUTTON, overflow=TOOLBAR_OVERFLOW)
        self.wait(
            lambda: self.driver.exists(AUTOMATION_NEW_FOLDER), what="New ▸ Folder"
        )
        self.driver.click(AUTOMATION_NEW_FOLDER)
        folder_id = self._name_folder("automationFolders", f"Bulk {tag}")
        self._rows_shown(rows, True, "New ▸ Folder")

        # 1. A click and Shift+Down twice select all three.
        self._select_range(rows)
        self._expect_selection(AUTOMATION_COUNT, rows, rows, "a range")

        # 2. Ctrl/Cmd+Space takes the middle one out; Clear empties it.
        self._toggle(middle)
        self._expect_selection(AUTOMATION_COUNT, rows, [first, last], "a toggle")
        self.driver.click(AUTOMATION_CLEAR)
        self._expect_selection(AUTOMATION_COUNT, rows, [], "Clear")

        # 3. Click one, Ctrl/Cmd+Space another: Move 2 to folder files both.
        self.driver.click(first)
        self._toggle(last)
        self._expect_selection(AUTOMATION_COUNT, rows, [first, last], "a toggle in")
        self._right_click(first)
        self._bulk_entry(AUTOMATION_BULK_MOVE, "Move 2 to folder")
        self._pick(automation_move_entry_testid(folder_id))
        filed = {ids[0]: folder_id, ids[1]: None, ids[2]: folder_id}
        self._expect_members(
            "automations", AUTOMATIONS_FILE, "automations", filed, "Move 2 to folder"
        )
        self._expect_selection(AUTOMATION_COUNT, rows, [], "the bulk move")
        self.restart_app()
        self.show_automations()
        self._expect_members(
            "automations", AUTOMATIONS_FILE, "automations", filed, "a restart"
        )

        # 4. Delete 2 asks once; one Undo brings both back. The folder stays
        # open, so its two rows stand together in it.
        self._rows_shown(rows, True, "the restart")
        in_folder = [first, last]
        gone = [ids[0], ids[2]]
        self._select_range(in_folder)
        self._expect_selection(
            AUTOMATION_COUNT, rows, in_folder, "a range in the folder"
        )
        self._right_click(first)
        self._bulk_entry(AUTOMATION_BULK_DELETE, "Delete 2 automations")
        self._confirm([delete_title(2, "automations"), names[0], names[2]])
        self._rows_shown(in_folder, False, "the bulk delete")
        self._undo(AUTOMATION_UNDO)
        self._rows_shown(in_folder, True, "the Undo")
        self._expect_present(
            "automations", AUTOMATIONS_FILE, "automations", ids, ids, "the Undo"
        )

        # Deleted again and past the Undo window, both are gone from the file.
        self._select_range(in_folder)
        self._expect_selection(AUTOMATION_COUNT, rows, in_folder, "a range again")
        self._right_click(first)
        self._bulk_entry(AUTOMATION_BULK_DELETE, "Delete 2 automations")
        self._confirm([delete_title(2, "automations")])
        self._rows_shown(in_folder, False, "the second bulk delete")
        self.wait(
            lambda: (
                ids_present(self._file(AUTOMATIONS_FILE).get("automations"), ids)
                == [ids[1]]
            ),
            timeout=UNDO_WINDOW_S + 20,
            what=f"{AUTOMATIONS_FILE} to lose {gone} once the Undo window ends",
        )
        self._rows_shown([middle], True, "the bulk delete")

    # ── Workspaces ───────────────────────────────────────────────────────────
    def test_workspaces(self):
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids("w", tag, 3)
        names = [f"Multi {letter} {tag}" for letter in "ABC"]
        doc = {
            "version": str(current_store_version(WORKSPACES_FILE)),
            "workspaces": [workspace_entry(i, n) for i, n in zip(ids, names)],
        }
        self.restart_app(between=lambda: self._write(WORKSPACES_FILE, doc))
        self._ensure_sidebar("workspaces", WORKSPACES_VIEW)
        first, middle, last = (workspace_row_testid(i) for i in ids)
        rows = [first, middle, last]
        self._rows_shown(rows, True, "the seed")

        # The folder the selection moves to: the toolbar's "…" ▸ New folder.
        self.invoke_toolbar_action(
            WORKSPACE_NEW_FOLDER, overflow=WORKSPACE_TOOLBAR_OVERFLOW
        )
        folder_id = self._name_folder("workspaceFolders", f"Bulk {tag}")
        self._rows_shown(rows, True, "New folder")

        # 1. A click and Shift+Down twice select all three.
        self._select_range(rows)
        self._expect_selection(WORKSPACE_COUNT, rows, rows, "a range")

        # 2. Ctrl/Cmd+Space takes the middle one out; Clear empties it.
        self._toggle(middle)
        self._expect_selection(WORKSPACE_COUNT, rows, [first, last], "a toggle")
        self.driver.click(WORKSPACE_CLEAR)
        self._expect_selection(WORKSPACE_COUNT, rows, [], "Clear")

        # 3. Click one, Ctrl/Cmd+Space another: Move 2 to folder files both.
        self.driver.click(first)
        self._toggle(last)
        self._expect_selection(WORKSPACE_COUNT, rows, [first, last], "a toggle in")
        self._right_click(first)
        self._bulk_entry(WORKSPACE_BULK_MOVE, "Move 2 to folder")
        self._pick(workspace_move_entry_testid(folder_id))
        filed = {ids[0]: folder_id, ids[1]: None, ids[2]: folder_id}
        self._expect_members(
            "workspaces", WORKSPACES_FILE, "workspaces", filed, "Move 2 to folder"
        )
        self._expect_selection(WORKSPACE_COUNT, rows, [], "the bulk move")

        # 4. Delete 2 asks once; one Undo brings both back.
        in_folder = [first, last]
        self._rows_shown(in_folder, True, "the bulk move")
        self._select_range(in_folder)
        self._expect_selection(
            WORKSPACE_COUNT, rows, in_folder, "a range in the folder"
        )
        self._right_click(first)
        self._bulk_entry(WORKSPACE_BULK_DELETE, "Delete 2 workspaces")
        self._confirm([delete_title(2, "workspaces"), names[0], names[2]])
        self._rows_shown(in_folder, False, "the bulk delete")
        self._undo(WORKSPACE_UNDO)
        self._rows_shown(in_folder, True, "the Undo")
        self._expect_present(
            "workspaces", WORKSPACES_FILE, "workspaces", ids, ids, "the Undo"
        )

        # Deleted again and past the Undo window, both are gone from the file.
        self._select_range(in_folder)
        self._expect_selection(WORKSPACE_COUNT, rows, in_folder, "a range again")
        self._right_click(first)
        self._bulk_entry(WORKSPACE_BULK_DELETE, "Delete 2 workspaces")
        self._confirm([delete_title(2, "workspaces")])
        self._rows_shown(in_folder, False, "the second bulk delete")
        self.wait(
            lambda: (
                ids_present(self._file(WORKSPACES_FILE).get("workspaces"), ids)
                == [ids[1]]
            ),
            timeout=UNDO_WINDOW_S + 20,
            what=f"{WORKSPACES_FILE} to keep only {ids[1]} once the Undo window ends",
        )
        self._rows_shown([middle], True, "the bulk delete")

    # ── Services ─────────────────────────────────────────────────────────────
    def test_services(self):
        tag = uuid.uuid4().hex[:8]
        tunnel_ids = seed_ids("t", tag, 2)
        server_ids = seed_ids("s", tag, 2)
        tunnel_names = [f"Tunnel {letter} {tag}" for letter in "AB"]
        server_names = [f"Share {letter} {tag}" for letter in "AB"]

        def write() -> None:
            self._write(
                TUNNELS_FILE,
                {
                    "version": TUNNELS_VERSION,
                    "userOrder": True,
                    "tunnels": [
                        tunnel_entry(i, n) for i, n in zip(tunnel_ids, tunnel_names)
                    ],
                },
            )
            self._write(
                SERVERS_FILE,
                {
                    "version": SERVERS_VERSION,
                    "userOrder": True,
                    "servers": [
                        server_entry(i, n, str(served_folder()), self.free_port())
                        for i, n in zip(server_ids, server_names)
                    ],
                },
            )

        self.restart_app(between=write)
        self.open_services_sidebar()
        tunnels = [tunnel_row_testid(i) for i in tunnel_ids]
        servers = [server_row_testid(i) for i in server_ids]
        self._rows_shown(tunnels + servers, True, "the seed")

        # The tunnel folder the selection moves to: New ▾ ▸ Folder for SSH tunnels.
        self.choose_new_service("folder-tunnel")
        folder_id = self._name_folder("tunnelFolders", f"Bulk {tag}")
        self._rows_shown(tunnels, True, "New ▸ Folder")

        # 1. A click and Shift+Down select two tunnels; Move 2 to folder files both.
        self._select_range(tunnels)
        self._expect_selection(SERVICE_COUNT, tunnels, tunnels, "a range of tunnels")
        self._right_click(tunnels[0])
        self._bulk_entry(TUNNEL_BULK_MOVE, "Move 2 to folder")
        self._pick(tunnel_move_entry_testid(folder_id))
        filed = {i: folder_id for i in tunnel_ids}
        self._expect_members(
            "tunnels", TUNNELS_FILE, "tunnels", filed, "Move 2 to folder"
        )
        self._expect_selection(SERVICE_COUNT, tunnels, [], "the bulk move")

        # 2. Delete 2 tunnels asks once; one Undo brings both back.
        self._rows_shown(tunnels, True, "the bulk move")
        self._select_range(tunnels)
        self._expect_selection(SERVICE_COUNT, tunnels, tunnels, "a range in the folder")
        self._right_click(tunnels[0])
        self._bulk_entry(TUNNEL_BULK_DELETE, "Delete 2 tunnels")
        self._confirm([delete_title(2, "tunnels"), *tunnel_names])
        self._rows_shown(tunnels, False, "the bulk delete")
        self._expect_present(
            "tunnels", TUNNELS_FILE, "tunnels", tunnel_ids, [], "the bulk delete"
        )
        self._undo(TUNNEL_UNDO)
        self._expect_present(
            "tunnels", TUNNELS_FILE, "tunnels", tunnel_ids, tunnel_ids, "the Undo"
        )
        self._rows_shown(tunnels, True, "the Undo")

        # 3. Start 2 runs both stopped file servers; Stop 2 asks once and
        # stops both; Restart 2 on two running ones asks once, and both run
        # again afterwards (#9825). They end stopped, as step 4 wants.
        self._bulk_run(servers, SERVER_BULK_START, "Start 2")
        self._servers_run(server_ids, True, "Start 2")
        self._bulk_run(
            servers, SERVER_BULK_STOP, "Stop 2", asks=run_many_title("stop", 2)
        )
        self._servers_run(server_ids, False, "Stop 2")
        self._bulk_run(servers, SERVER_BULK_START, "Start 2")
        self._servers_run(server_ids, True, "Start 2 again")
        self._bulk_run(
            servers,
            SERVER_BULK_RESTART,
            "Restart 2",
            asks=run_many_title("restart", 2),
        )
        self._servers_run(server_ids, True, "Restart 2")
        self._bulk_run(
            servers, SERVER_BULK_STOP, "Stop 2", asks=run_many_title("stop", 2)
        )
        self._servers_run(server_ids, False, "the last Stop 2")

        # 4. One file server runs: the confirm names it, and the one Undo
        # brings both back and starts it again.
        self.start_server(server_ids[0])
        self._select_range(servers)
        self._expect_selection(SERVICE_COUNT, servers, servers, "a range of servers")
        self._right_click(servers[0])
        self._bulk_entry(SERVER_BULK_DELETE, "Delete 2 file servers")
        self._confirm(
            [delete_title(2, "file servers"), running_sentence(server_names[0])]
        )
        self.wait(
            lambda: all(self.find_server(n) is None for n in server_names),
            what="both file servers to leave the store",
        )
        self._undo(SERVER_UNDO)
        restored = [self.require_server(n) for n in server_names]
        self.wait(
            lambda: self.server_running(str(restored[0]["id"])),
            what=f"Undo to start {server_names[0]!r} again",
        )
        assert not self.server_running(str(restored[1]["id"])), (
            f"Undo started {server_names[1]!r}, which was not running"
        )
        self.wait(
            lambda: (
                sorted(
                    s.get("name")
                    for s in self._file(SERVERS_FILE).get("servers") or []
                    if isinstance(s, dict)
                )
                == sorted(server_names)
            ),
            what=f"{SERVERS_FILE} to hold both file servers after the Undo",
        )
        self.stop_server(str(restored[0]["id"]))


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_seed_ids_are_unique_per_prefix_and_tag():
    assert len(set(seed_ids("a", "x", 3))) == 3
    assert not set(seed_ids("a", "x", 3)) & set(seed_ids("a", "y", 3))
    assert not set(seed_ids("a", "x", 3)) & set(seed_ids("w", "x", 3))


def test_the_automation_seed_is_top_level_only():
    ids = seed_ids("a", "x", 3)
    doc = automations_doc(ids, ["A", "B", "C"])
    assert doc["version"] == AUTOMATIONS_VERSION
    assert "folders" not in doc
    assert [a["id"] for a in doc["automations"]] == ids
    assert membership(doc["automations"], ids) == dict.fromkeys(ids)


def test_service_seeds_never_start():
    assert tunnel_entry("t", "T")["autoStart"] is False
    assert server_entry("s", "S", "/srv", 8080)["autoStart"] is False


def test_the_words_the_app_shows():
    assert count_line(3) == "3 selected"
    assert delete_title(2, "automations") == "Delete 2 automations?"
    assert running_sentence("db") == "“db” is running. Deleting stops it."
    assert run_many_title("stop", 2) == "Stop 2 running services?"
    assert run_many_title("restart", 2) == "Restart 2 running services?"


def test_the_toggle_chord_follows_the_platform():
    assert toggle_modifiers("darwin") == {"meta": True}
    assert toggle_modifiers("linux") == {"ctrl": True}
    assert toggle_modifiers("win32") == {"ctrl": True}


def test_record_lookups():
    items = [
        {"id": "a", "folderId": "f1"},
        {"id": "b"},
        "junk",
        {"id": "other", "folderId": "f1"},
    ]
    assert membership(items, ["a", "b"]) == {"a": "f1", "b": None}
    assert membership(None, ["a"]) == {}
    assert ids_present(items, ["b", "a", "c"]) == ["b", "a"]
    assert ids_present(None, ["a"]) == []
    assert folder_named([{"id": "f", "name": "Ops"}], "Ops") == {
        "id": "f",
        "name": "Ops",
    }
    assert folder_named("nope", "Ops") is None


def test_testid_builders():
    assert automation_row_testid("x") == "automation-item-x"
    assert workspace_row_testid("x") == "workspace-item-x"
    assert tunnel_row_testid("x") == "tunnel-item-x"
    assert server_row_testid("x") == "server-item-x"
    assert automation_move_entry_testid("f") == f"{AUTOMATION_BULK_MOVE}-f"
    assert workspace_move_entry_testid("f") == f"{WORKSPACE_BULK_MOVE}-f"
    assert tunnel_move_entry_testid("f") == f"{TUNNEL_BULK_MOVE}-f"
    assert {SERVER_BULK_START, SERVER_BULK_STOP, SERVER_BULK_RESTART} == {
        f"{SERVER_BULK_DELETE.removesuffix('-delete')}-{run}"
        for run in ("start", "stop", "restart")
    }
