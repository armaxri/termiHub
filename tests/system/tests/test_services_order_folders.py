"""The Services order and folders in the real app (#9310, from #9278).

#9278 gave the SSH tunnels and file servers of the Services sidebar an order of
their own and folders inside each group. Rust, store, sidebar and visual tests
cover them; this suite drives the built app and checks the store, the rendered
rows and the store files (``tunnels.json``, ``embedded_servers.json``) after
each step.

**The order** (:meth:`TestServicesOrderFolders.test_order_survives_restart`):

1. Files written before #9278 (no ``userOrder``, no ``folders``) load in name
   order, without folders.
2. Ctrl/Cmd+Shift+Down on a tunnel row and the row menu's **Move up** move it
   within its group; the row menu's **Move up** moves a file server. Each move
   stores the whole order the user saw and sets ``userOrder``.
3. The order survives a restart.

**The folders** (:meth:`TestServicesOrderFolders.test_folder_journey_survives_restart`):

1. **New ▾ ▸ Folder for SSH tunnels** / **Folder for file servers** create a
   folder in each group; **F2** renames one; its row menu's **New subfolder**
   nests another in it.
2. The row menu's **Move to folder** puts a tunnel in the folder, another in
   the subfolder and the file server in its group's folder.
3. Closed, the folder hides its rows and counts them. Folders, names, nesting,
   contents and the closed state survive a restart.
4. Deleting the folder (row menu ▸ **Delete**) asks first and names what moves
   up; **Undo** brings it back. Deleted again (the **Delete** key) and past the
   Undo window, it is gone: its tunnel is at
   the group's top level and its subfolder is a top-level folder.

**New … here** (:meth:`TestServicesOrderFolders.test_new_here_lands_in_the_folder`,
#9834, from #9823):

1. A tunnel folder's row menu ▸ **New tunnel ▸ Reach something through a
   server** opens the tunnel editor; saved, the tunnel's ``folderId`` in the
   store and in ``tunnels.json`` is that folder, and its row shows inside it.
2. A file-server folder's row menu ▸ **New file server ▸ HTTP** does the same
   for a file server (``embedded_servers.json``).

Seeds are written while the app is down. The pure helpers are tested app-free
at the bottom of the file. Marked ``integration``: the live class needs the
built test-bridge app.
"""

from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import ConnectionsUi, SidebarUi, SystemTest
from termihub_harness.ui.embedded_services import EmbeddedServicesUi, served_folder

TUNNELS_FILE = "tunnels.json"
SERVERS_FILE = "embedded_servers.json"
#: ``TunnelStore::CURRENT_VERSION`` forwards nothing readable for
#: ``current_store_version`` (``tunnel/config.rs``), nor does
#: ``EmbeddedServerStore::CURRENT_VERSION`` (``embedded_servers/config.rs``).
TUNNELS_VERSION = "1"
SERVERS_VERSION = "2"

#: Seeded names, in the stored order: not alphabetical, so a list that kept the
#: stored order of a file from before #9278 fails at the seed check.
TUNNEL_NAMES = ("Zulu", "Alpha", "Mike")
SERVER_NAMES = ("Yankee", "Bravo")

NAME_INPUT = "inline-folder-name-input"
NAME_CONFIRM = "inline-folder-confirm"
CTX_NEW_SUBFOLDER = "context-folder-new-subfolder"
CTX_FOLDER_DELETE = "context-folder-delete"
CONFIRM_DIALOG = "confirm-delete-dialog"
CONFIRM_DELETE = "confirm-delete-confirm"
#: A Services folder's New tunnel ▸ / New file server ▸ (#9823): the submenu
#: trigger, and its entries ``context-folder-new-<New ▾ entry id>``.
CTX_NEW_TUNNEL = "context-folder-new-tunnel"
CTX_NEW_FILE_SERVER = "context-folder-new-file-server"
CTX_NEW_PREFIX = "context-folder-new"
#: The tunnel editor (``TunnelEditor``) a folder's New tunnel ▸ opens.
TUNNEL_EDITOR_TITLE = "tunnel-editor-title"
TUNNEL_EDITOR_NAME = "tunnel-editor-name"
TUNNEL_EDITOR_SSH = "tunnel-editor-ssh-connection"
TUNNEL_EDITOR_LOCAL_PORT = "tunnel-editor-local-port"
TUNNEL_EDITOR_REMOTE_HOST = "tunnel-editor-remote-host"
TUNNEL_EDITOR_REMOTE_PORT = "tunnel-editor-remote-port"
TUNNEL_EDITOR_SAVE = "tunnel-editor-save"
#: The local tunnel's title in its editor (``service.new.local``).
LOCAL_TUNNEL_TITLE = "Reach something through a server"
UNDO_TOAST = "folder-delete-undo-toast"
#: ``showUndoToast`` tags the toast's button ``<toast testid>-undo``.
UNDO = f"{UNDO_TOAST}-undo"
#: How long a delete stays undoable (``UNDO_WINDOW_MS``, utils/undoableDelete.ts).
UNDO_WINDOW_S = 10.0

#: The two groups: the kind's row prefix, menu prefix, store keys and file.
TUNNEL = "tunnel"
SERVER = "fileServer"
ROW_PREFIX = {TUNNEL: "tunnel", SERVER: "server"}
STATE_KEY = {TUNNEL: "tunnels", SERVER: "embeddedServers"}
FOLDERS_KEY = {TUNNEL: "tunnelFolders", SERVER: "embeddedServerFolders"}
FILE = {TUNNEL: TUNNELS_FILE, SERVER: SERVERS_FILE}
LIST_KEY = {TUNNEL: "tunnels", SERVER: "servers"}


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(prefix: str, tag: str, count: int) -> list[str]:
    """``count`` ids for one journey, unique per ``tag``."""
    return [f"svcord-{prefix}-{tag}-{i}" for i in range(count)]


def tunnel_entry(item_id: str, name: str) -> dict[str, Any]:
    """A stored local tunnel over a saved connection that does not exist.

    It never starts (no auto start), so the missing connection only gives the
    row a reason line; the order and folders do not care.
    """
    return {
        "id": item_id,
        "name": name,
        "sshConnectionId": "svcord-missing",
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


def tunnels_doc(entries: list[dict[str, Any]], *, user_order: bool) -> dict[str, Any]:
    """``tunnels.json``; without ``user_order`` it is a file from before #9278."""
    doc: dict[str, Any] = {"version": TUNNELS_VERSION, "tunnels": entries}
    if user_order:
        doc["userOrder"] = True
    return doc


def servers_doc(entries: list[dict[str, Any]], *, user_order: bool) -> dict[str, Any]:
    """``embedded_servers.json``; without ``user_order`` it is from before #9278."""
    doc: dict[str, Any] = {"version": SERVERS_VERSION, "servers": entries}
    if user_order:
        doc["userOrder"] = True
    return doc


def by_name(ids: list[str], names: tuple[str, ...]) -> list[str]:
    """``ids`` in the order of their ``names``: how a file from before #9278 shows."""
    return [i for _, i in sorted(zip(names, ids))]


def ids_in(items: Any, wanted: list[str]) -> list[str]:
    """The ids of ``items`` (store entries or stored records) in ``wanted``, in order."""
    if not isinstance(items, list):
        return []
    return [
        item["id"]
        for item in items
        if isinstance(item, dict) and item.get("id") in wanted
    ]


def rendered_order(tops: dict[str, Optional[float]]) -> list[str]:
    """The ids whose row is rendered (a ``top``), top to bottom."""
    shown = [(top, item_id) for item_id, top in tops.items() if top is not None]
    return [item_id for _, item_id in sorted(shown)]


def move(order: list[str], item_id: str, new_index: int) -> list[str]:
    """``order`` with ``item_id`` moved to ``new_index``."""
    out = [i for i in order if i != item_id]
    out.insert(new_index, item_id)
    return out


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


def membership(items: Any, ids: list[str]) -> dict[str, Optional[str]]:
    """``{id: folderId or None}`` for the ``ids`` found in a service list."""
    if not isinstance(items, list):
        return {}
    return {
        item["id"]: item.get("folderId") or None
        for item in items
        if isinstance(item, dict) and item.get("id") in ids
    }


def reorder_modifiers(platform: str = sys.platform) -> dict[str, bool]:
    """The reorder chord's modifiers: Cmd+Shift on macOS, Ctrl+Shift elsewhere."""
    return (
        {"meta": True, "shift": True}
        if platform == "darwin"
        else {"ctrl": True, "shift": True}
    )


def row_testid(kind: str, item_id: str) -> str:
    """A service row's test id (``tunnel-item-<id>`` / ``server-item-<id>``)."""
    return f"{ROW_PREFIX[kind]}-item-{item_id}"


def more_testid(kind: str, item_id: str) -> str:
    """A service row's "…" button."""
    return f"{ROW_PREFIX[kind]}-more-{item_id}"


def move_testid(kind: str, item_id: str, direction: str) -> str:
    """The row menu's Move up / Move down (``direction`` = ``up`` / ``down``)."""
    return f"{ROW_PREFIX[kind]}-more-move-{direction}-{item_id}"


def move_folder_testid(kind: str, item_id: str, folder_id: Optional[str] = None) -> str:
    """The row menu's Move to folder trigger, or its entry for ``folder_id``."""
    base = f"{ROW_PREFIX[kind]}-more-move-folder-{item_id}"
    return base if folder_id is None else f"{base}-{folder_id}"


def folder_new_entry_testid(entry: str) -> str:
    """A folder's New … ▸ entry for the New ▾ entry ``entry`` (``tunnel-local``)."""
    return f"{CTX_NEW_PREFIX}-{entry}"


def named(items: Any, name: str) -> Optional[dict[str, Any]]:
    """The record called ``name`` in a list of records, or ``None``."""
    if not isinstance(items, list):
        return None
    return next(
        (i for i in items if isinstance(i, dict) and i.get("name") == name), None
    )


def folder_row_testid(folder_id: str) -> str:
    """A Services folder row (``service-folder-toggle-<id>``)."""
    return f"service-folder-toggle-{folder_id}"


def folder_more_testid(folder_id: str) -> str:
    """A Services folder row's "…" button."""
    return f"service-folder-more-{folder_id}"


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestServicesOrderFolders(
    ConnectionsUi, EmbeddedServicesUi, SidebarUi, SystemTest
):
    """Order the services, file them in folders; it all survives a restart."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a menu or the confirm open; the next reseeds.
        self.driver.close_menus()

    # ── seeding and reading ──────────────────────────────────────────────────
    def _seed(self, *, user_order: bool) -> tuple[list[str], list[str]]:
        """Three tunnels and two file servers written while the app is down."""
        tag = uuid.uuid4().hex[:8]
        tunnels = seed_ids("t", tag, len(TUNNEL_NAMES))
        servers = seed_ids("s", tag, len(SERVER_NAMES))

        def write() -> None:
            config = Path(self.config_dir)
            (config / TUNNELS_FILE).write_text(
                json.dumps(
                    tunnels_doc(
                        [
                            tunnel_entry(i, f"{name} {tag}")
                            for i, name in zip(tunnels, TUNNEL_NAMES)
                        ],
                        user_order=user_order,
                    ),
                    indent=2,
                ),
                encoding="utf-8",
            )
            (config / SERVERS_FILE).write_text(
                json.dumps(
                    servers_doc(
                        [
                            server_entry(
                                i,
                                f"{name} {tag}",
                                str(served_folder()),
                                self.free_port(),
                            )
                            for i, name in zip(servers, SERVER_NAMES)
                        ],
                        user_order=user_order,
                    ),
                    indent=2,
                ),
                encoding="utf-8",
            )

        self.restart_app(between=write)
        self.open_services_sidebar()
        return tunnels, servers

    def _file(self, kind: str) -> dict[str, Any]:
        try:
            doc = json.loads(
                (Path(self.config_dir) / FILE[kind]).read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return {}
        return doc if isinstance(doc, dict) else {}

    def _rendered(self, kind: str, ids: list[str]) -> list[str]:
        tops: dict[str, Optional[float]] = {}
        for item_id in ids:
            row = row_testid(kind, item_id)
            if not self.driver.exists(row):
                tops[item_id] = None
                continue
            rect = self.driver.measure_element(row).get("rect") or {}
            tops[item_id] = rect.get("y") if rect.get("height") else None
        return rendered_order(tops)

    def _expect_shown(
        self, kind: str, ids: list[str], expected: list[str], after: str
    ) -> None:
        """The store and the rows show ``expected``."""
        self.wait(
            lambda: ids_in(self.driver.get_state(STATE_KEY[kind]), ids) == expected,
            what=f"the {kind} store order {expected} after {after}",
        )
        self.wait(
            lambda: self._rendered(kind, ids) == expected,
            what=f"the {kind} rows in the order {expected} after {after}",
        )

    def _expect_order(
        self, kind: str, ids: list[str], expected: list[str], after: str
    ) -> None:
        """The store, the rows and the file show ``expected``; the file says so."""
        self._expect_shown(kind, ids, expected, after)
        self.wait(
            lambda: (
                ids_in(self._file(kind).get(LIST_KEY[kind]), ids) == expected
                and self._file(kind).get("userOrder") is True
            ),
            what=f"{FILE[kind]} to store the user order {expected} after {after}",
        )

    def _store_folder(self, kind: str, folder_id: str) -> Optional[dict[str, Any]]:
        return folder_by_id(self.driver.get_state(FOLDERS_KEY[kind]), folder_id)

    def _file_folder(self, kind: str, folder_id: str) -> Optional[dict[str, Any]]:
        return folder_by_id(self._file(kind).get("folders"), folder_id)

    def _expect_folder(
        self, kind: str, folder_id: str, after: str, **fields: Any
    ) -> None:
        """The store and the file both hold the folder with ``fields``."""

        def matches(folder: Optional[dict[str, Any]]) -> bool:
            return folder is not None and all(
                folder.get(k) == v for k, v in fields.items()
            )

        self.wait(
            lambda: matches(self._store_folder(kind, folder_id)),
            what=f"the store's {kind} folder {fields} after {after}",
        )
        self.wait(
            lambda: matches(self._file_folder(kind, folder_id)),
            what=f"{FILE[kind]}'s folder {fields} after {after}",
        )

    def _expect_members(
        self, kind: str, ids: list[str], expected: dict[str, Optional[str]], after: str
    ) -> None:
        """The store and the file both put ``ids`` in the ``expected`` folders."""
        self.wait(
            lambda: membership(self.driver.get_state(STATE_KEY[kind]), ids) == expected,
            what=f"the store to file the {kind}s as {expected} after {after}",
        )
        self.wait(
            lambda: membership(self._file(kind).get(LIST_KEY[kind]), ids) == expected,
            what=f"{FILE[kind]} to file them as {expected} after {after}",
        )

    def _expanded(self, folder_id: str) -> bool:
        return (
            self.driver.get_attribute(folder_row_testid(folder_id), "aria-expanded")
            == "true"
        )

    def _rows_shown(self, kind: str, ids: list[str], shown: bool, after: str) -> None:
        for item_id in ids:
            row = row_testid(kind, item_id)
            self.wait(
                lambda r=row: self.driver.exists(r) == shown,
                what=f"the row {row} to {'show' if shown else 'hide'} after {after}",
            )

    # ── gestures ─────────────────────────────────────────────────────────────
    def _row_menu(self, row: str, more: str, entries: list[str]) -> None:
        """Hover ``row``, open its "…" and click ``entries`` in turn (submenus)."""
        self.wait(lambda: self.driver.exists(row), what=f"the row {row}")
        # "…" only shows on a hovered, focused or selected row.
        self.driver.force_hover(row)
        try:
            self.wait(lambda: self.driver.exists(more), what=f'the "…" button of {row}')
            if not self.driver.exists(entries[0]):
                self.driver.click(more)
            for entry in entries:
                self.wait(
                    lambda e=entry: self.driver.exists(e),
                    what=f"the menu entry {entry}",
                )
                self.driver.click(entry)
        finally:
            self.driver.force_hover(None)
            self.driver.close_menus()

    def _move_with_keys(self, kind: str, item_id: str, key: str) -> None:
        """Ctrl/Cmd+Shift+``key`` on the focused row."""
        self.driver.press_key(key, row_testid(kind, item_id), **reorder_modifiers())

    def _move_with_menu(self, kind: str, item_id: str, direction: str) -> None:
        self._row_menu(
            row_testid(kind, item_id),
            more_testid(kind, item_id),
            [move_testid(kind, item_id, direction)],
        )

    def _move_to_folder(self, kind: str, item_id: str, folder_id: str) -> None:
        """Row "…" ▸ Move to folder ▸ ``folder_id``."""
        self._row_menu(
            row_testid(kind, item_id),
            more_testid(kind, item_id),
            [
                move_folder_testid(kind, item_id),
                move_folder_testid(kind, item_id, folder_id),
            ],
        )

    def _name_folder(self, kind: str, name: str) -> str:
        """Type ``name`` in the open folder name input and confirm; the folder's id."""
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="the folder name input")
        self.driver.type(NAME_INPUT, name)
        self.driver.click(NAME_CONFIRM)
        folder = self.wait(
            lambda: folder_named(self.driver.get_state(FOLDERS_KEY[kind]), name),
            what=f"the {kind} folder {name!r} in the store",
        )
        return str(folder["id"])

    def _create_folder(self, kind: str, name: str) -> str:
        """New ▾ ▸ Folder for SSH tunnels / file servers, named ``name``."""
        self.choose_new_service(f"folder-{kind}")
        return self._name_folder(kind, name)

    def _create_subfolder(self, kind: str, parent_id: str, name: str) -> str:
        """The folder row menu's New subfolder, named ``name``."""
        self._row_menu(
            folder_row_testid(parent_id),
            folder_more_testid(parent_id),
            [CTX_NEW_SUBFOLDER],
        )
        return self._name_folder(kind, name)

    def _rename_with_f2(self, folder_id: str, name: str) -> None:
        row = folder_row_testid(folder_id)
        self.driver.press_key("F2", row)
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="F2 to start the rename")
        self.driver.type(NAME_INPUT, name)
        self.driver.press_key("Enter", NAME_INPUT)
        self.wait(
            lambda: not self.driver.exists(NAME_INPUT), what="Enter to end the rename"
        )
        self.wait(lambda: self.driver.exists(row), what="the renamed folder row")

    def _toggle(self, folder_id: str, expanded: bool) -> None:
        """Click the folder row until it is ``expanded``."""
        row = folder_row_testid(folder_id)
        self.wait(lambda: self.driver.exists(row), what=f"the folder row {row}")
        if self._expanded(folder_id) != expanded:
            self.driver.click(row)
        self.wait(
            lambda: self._expanded(folder_id) == expanded,
            what=f"the folder to {'open' if expanded else 'close'}",
        )

    def _confirm_delete(
        self, folder_id: str, *, says: list[str], with_key: bool = False
    ) -> None:
        """Delete the folder (row menu ▸ Delete, or the Delete key with
        ``with_key``); the confirm says each of ``says``; confirm.

        The key is pressed on the row, not clicked: a confirm closed just before
        can still be animating out over the list, and a click would hit it.
        """
        if with_key:
            self.driver.press_key("Delete", folder_row_testid(folder_id))
        else:
            self._row_menu(
                folder_row_testid(folder_id),
                folder_more_testid(folder_id),
                [CTX_FOLDER_DELETE],
            )
        self.wait(lambda: self.driver.exists(CONFIRM_DIALOG), what="the delete confirm")
        text = self.driver.get_text(CONFIRM_DIALOG) or ""
        for words in says:
            assert words in text, f"the delete confirm does not say {words!r}: {text!r}"
        self.driver.click(CONFIRM_DELETE)
        self.wait(
            lambda: not self.driver.exists(folder_row_testid(folder_id)),
            what="the folder row to go",
        )

    def _new_here(self, folder_id: str, trigger: str, entry: str) -> None:
        """The folder row menu's New … ▸ ``entry`` (#9823)."""
        self._row_menu(
            folder_row_testid(folder_id),
            folder_more_testid(folder_id),
            [trigger, folder_new_entry_testid(entry)],
        )

    def _expect_saved_in(self, kind: str, name: str, folder_id: str) -> str:
        """The store and the file hold ``name`` in ``folder_id``; its id.

        Its row shows one level below the folder's (the group is level 1).
        """
        item = self.wait(
            lambda: named(self.driver.get_state(STATE_KEY[kind]), name),
            what=f"the {kind} {name!r} in the store",
        )
        item_id = str(item["id"])
        self._expect_members(kind, [item_id], {item_id: folder_id}, "its save")
        self.wait(
            lambda: (
                self.driver.get_attribute(row_testid(kind, item_id), "aria-level")
                == "3"
            ),
            what=f"the row of {name!r} inside its folder",
        )
        return item_id

    # ── the order ────────────────────────────────────────────────────────────
    def test_order_survives_restart(self):
        tunnels, servers = self._seed(user_order=False)

        # 1. Files from before #9278 show by name, without folders.
        shown = by_name(tunnels, TUNNEL_NAMES)  # Alpha, Mike, Zulu
        self._expect_shown(TUNNEL, tunnels, shown, "loading a file from before #9278")
        shown_servers = by_name(servers, SERVER_NAMES)  # Bravo, Yankee
        self._expect_shown(
            SERVER, servers, shown_servers, "loading a file from before #9278"
        )
        assert not self.driver.get_state(FOLDERS_KEY[TUNNEL])
        assert not self.driver.get_state(FOLDERS_KEY[SERVER])
        assert not any(
            self.driver.exists(f"service-folder-toggle-{i}") for i in tunnels + servers
        )

        # 2. Ctrl/Cmd+Shift+Down moves the first tunnel down one.
        first = shown[0]
        self._move_with_keys(TUNNEL, first, "ArrowDown")
        shown = move(shown, first, 1)
        self._expect_order(TUNNEL, tunnels, shown, "the move keys")

        # The row menu's Move up moves the last tunnel up one.
        last = shown[-1]
        self._move_with_menu(TUNNEL, last, "up")
        shown = move(shown, last, len(shown) - 2)
        self._expect_order(TUNNEL, tunnels, shown, "the row menu's Move up")

        # And the last file server, in its own group.
        last_server = shown_servers[-1]
        self._move_with_menu(SERVER, last_server, "up")
        shown_servers = move(shown_servers, last_server, 0)
        self._expect_order(SERVER, servers, shown_servers, "a file server's Move up")
        # The tunnels did not move with it.
        self._expect_order(TUNNEL, tunnels, shown, "a file server's Move up")

        # 3. The order survives a restart.
        self.restart_app()
        self.open_services_sidebar()
        self._expect_order(TUNNEL, tunnels, shown, "a restart")
        self._expect_order(SERVER, servers, shown_servers, "a restart")

    # ── the folders ──────────────────────────────────────────────────────────
    def test_folder_journey_survives_restart(self):
        tunnels, servers = self._seed(user_order=True)
        t_out, t_nested = tunnels[0], tunnels[1]
        server = servers[0]
        tag = uuid.uuid4().hex[:6]

        # 1. A folder in each group, renamed with F2, and a subfolder.
        folder_id = self._create_folder(TUNNEL, f"Ops {tag}")
        self._expect_folder(
            TUNNEL, folder_id, "New ▸ Folder", name=f"Ops {tag}", parentId=None
        )
        server_folder = self._create_folder(SERVER, f"Shares {tag}")
        self._expect_folder(SERVER, server_folder, "New ▸ Folder", parentId=None)
        assert self._store_folder(TUNNEL, server_folder) is None, (
            "the file servers' folder was made among the tunnels'"
        )

        renamed = f"Lab {tag}"
        self._rename_with_f2(folder_id, renamed)
        self._expect_folder(TUNNEL, folder_id, "F2", name=renamed)

        sub_name = f"Inner {tag}"
        sub_id = self._create_subfolder(TUNNEL, folder_id, sub_name)
        self._expect_folder(
            TUNNEL, sub_id, "New subfolder", name=sub_name, parentId=folder_id
        )

        # 2. Move to folder: a tunnel into the folder, one into the subfolder,
        # the file server into its group's folder.
        self._move_to_folder(TUNNEL, t_out, folder_id)
        self._move_to_folder(TUNNEL, t_nested, sub_id)
        expected = {t_out: folder_id, t_nested: sub_id, tunnels[2]: None}
        self._expect_members(TUNNEL, tunnels, expected, "Move to folder")
        self._move_to_folder(SERVER, server, server_folder)
        server_members = {server: server_folder, servers[1]: None}
        self._expect_members(SERVER, servers, server_members, "Move to folder")
        self.wait(
            lambda: (
                self.driver.get_attribute(row_testid(TUNNEL, t_nested), "aria-level")
                == "4"
            ),
            what="the subfolder's tunnel two levels below its group",
        )

        # 3. Closed, the folder hides both its tunnels and counts them.
        self._toggle(folder_id, False)
        self._rows_shown(TUNNEL, [t_out, t_nested], False, "closing the folder")
        self._rows_shown(TUNNEL, [tunnels[2]], True, "closing the folder")
        row = folder_row_testid(folder_id)
        self.wait(
            lambda: (self.driver.get_text(f"{row}-count") or "").strip() == "2",
            what="the closed folder to count its two tunnels",
        )
        self._expect_folder(TUNNEL, folder_id, "closing the folder", isExpanded=False)

        self.restart_app()
        self.open_services_sidebar()
        self.wait(
            lambda: self.driver.exists(row), what="the folder row after a restart"
        )
        self._expect_folder(
            TUNNEL,
            folder_id,
            "a restart",
            name=renamed,
            parentId=None,
            isExpanded=False,
        )
        self._expect_folder(
            TUNNEL, sub_id, "a restart", name=sub_name, parentId=folder_id
        )
        self._expect_folder(SERVER, server_folder, "a restart", name=f"Shares {tag}")
        assert not self._expanded(folder_id), "the folder came back open"
        self._expect_members(TUNNEL, tunnels, expected, "a restart")
        self._expect_members(SERVER, servers, server_members, "a restart")
        self._rows_shown(TUNNEL, [t_out, t_nested], False, "a restart")
        self._rows_shown(SERVER, [server], True, "a restart")

        # 4. Delete asks first, naming what moves up; Undo brings it back.
        self._toggle(folder_id, True)
        self._rows_shown(TUNNEL, [t_out, t_nested], True, "opening the folder")
        says = [renamed, "Its 1 tunnel and 1 subfolder will move to the top level."]
        self._confirm_delete(folder_id, says=says)
        self.wait(lambda: self.driver.exists(UNDO), what="the Undo toast")
        self.driver.click(UNDO)
        self.wait(lambda: self.driver.exists(row), what="Undo to bring the folder back")
        self._rows_shown(TUNNEL, [t_out, t_nested], True, "the undo")
        self._expect_members(TUNNEL, tunnels, expected, "the undo")

        # Deleted again and left past the Undo window, it is gone for good: its
        # tunnel is at the group's top level, its subfolder a top-level folder.
        # This time with the Delete key on the folder row.
        self._confirm_delete(folder_id, says=says, with_key=True)
        self.wait(
            lambda: self._store_folder(TUNNEL, folder_id) is None,
            timeout=UNDO_WINDOW_S + 20,
            what="the delete to be stored once the Undo window ends",
        )
        self.wait(
            lambda: self._file_folder(TUNNEL, folder_id) is None,
            what="the folder off disk",
        )
        self._expect_folder(TUNNEL, sub_id, "the delete", parentId=None)
        moved_up = {t_out: None, t_nested: sub_id, tunnels[2]: None}
        self._expect_members(TUNNEL, tunnels, moved_up, "the delete")
        self.wait(
            lambda: (
                self.driver.get_attribute(row_testid(TUNNEL, t_out), "aria-level")
                == "2"
            ),
            what="the moved-up tunnel at its group's top level",
        )
        # The file servers' folder was not touched.
        self._expect_members(SERVER, servers, server_members, "the delete")

    # ── New … here (#9834) ───────────────────────────────────────────────────
    def test_new_here_lands_in_the_folder(self):
        tunnels, servers = self._seed(user_order=True)
        tag = uuid.uuid4().hex[:6]

        # The tunnel needs a saved SSH connection to name; it is never started,
        # so nothing listens behind it. Its option value is its name.
        ssh = f"svcord-ssh-{tag}"
        self.switch_to_connections_sidebar()
        self.create_ssh_connection(
            ssh, host="127.0.0.1", port=22, username="svcord", connect=False
        )
        self.wait(
            lambda: self.find_connection(ssh) is not None, what="the SSH connection"
        )
        self.open_services_sidebar()

        # 1. A tunnel folder's New tunnel ▸ Reach something through a server.
        folder_id = self._create_folder(TUNNEL, f"Here {tag}")
        self._new_here(folder_id, CTX_NEW_TUNNEL, "tunnel-local")
        self.wait(
            lambda: self.driver.exists(TUNNEL_EDITOR_NAME), what="the tunnel editor"
        )
        title = self.driver.get_text(TUNNEL_EDITOR_TITLE) or ""
        assert LOCAL_TUNNEL_TITLE in title, f"the tunnel editor is titled {title!r}"
        tunnel_name = f"Made here {tag}"
        self.driver.type(TUNNEL_EDITOR_NAME, tunnel_name)
        self.wait(
            lambda: self._try_select(TUNNEL_EDITOR_SSH, ssh),
            what="the SSH connection option to load",
        )
        self.driver.type(TUNNEL_EDITOR_LOCAL_PORT, str(self.free_port()))
        self.driver.type(TUNNEL_EDITOR_REMOTE_HOST, "127.0.0.1")
        self.driver.type(TUNNEL_EDITOR_REMOTE_PORT, "5432")
        self.driver.click(TUNNEL_EDITOR_SAVE)
        self._expect_saved_in(TUNNEL, tunnel_name, folder_id)
        # The seeded tunnels stay where they were.
        self._expect_members(TUNNEL, tunnels, dict.fromkeys(tunnels), "the new tunnel")

        # 2. A file-server folder's New file server ▸ HTTP.
        server_folder = self._create_folder(SERVER, f"Shares here {tag}")
        self._new_here(server_folder, CTX_NEW_FILE_SERVER, "server-http")
        self.wait(
            lambda: self.driver.exists(self.DIALOG_NAME),
            what="the file server editor",
        )
        server_name = f"Shared here {tag}"
        self.fill_editor(server_name, port=self.free_port())
        self.driver.click(self.DIALOG_SAVE)
        self._expect_saved_in(SERVER, server_name, server_folder)
        self._expect_members(
            SERVER, servers, dict.fromkeys(servers), "the new file server"
        )


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_seed_ids_are_unique_per_tag_and_kind():
    assert len(set(seed_ids("t", "a", 3))) == 3
    assert not set(seed_ids("t", "a", 3)) & set(seed_ids("t", "b", 3))
    assert not set(seed_ids("t", "a", 2)) & set(seed_ids("s", "a", 2))


def test_seed_documents_from_before_9278_have_no_order_and_no_folders():
    tunnels = tunnels_doc([tunnel_entry("t", "T")], user_order=False)
    servers = servers_doc([server_entry("s", "S", "/srv", 8080)], user_order=False)
    for doc in (tunnels, servers):
        assert "userOrder" not in doc and "folders" not in doc
    assert tunnels["version"] == TUNNELS_VERSION
    assert servers["version"] == SERVERS_VERSION
    assert tunnels_doc([], user_order=True)["userOrder"] is True
    assert servers_doc([], user_order=True)["userOrder"] is True
    assert tunnels["tunnels"][0]["autoStart"] is False
    assert servers["servers"][0]["autoStart"] is False


def test_seeded_names_are_not_in_name_order():
    ids = ["a", "b", "c"]
    assert by_name(ids, TUNNEL_NAMES) == ["b", "c", "a"]
    assert by_name(ids, TUNNEL_NAMES) != ids
    assert by_name(["x", "y"], SERVER_NAMES) == ["y", "x"]


def test_order_readers():
    items = [{"id": "b"}, "junk", {"id": "x"}, {"id": "a"}]
    assert ids_in(items, ["a", "b"]) == ["b", "a"]
    assert ids_in(None, ["a"]) == []
    assert rendered_order({"a": 30.0, "b": None, "c": 10.0}) == ["c", "a"]
    assert move(["a", "b", "c"], "a", 1) == ["b", "a", "c"]
    assert move(["a", "b", "c"], "c", 1) == ["a", "c", "b"]


def test_folder_lookups_and_membership():
    folders = [{"id": "f1", "name": "Ops"}, "junk", {"id": "f2", "name": "Lab"}]
    assert folder_named(folders, "Lab") == {"id": "f2", "name": "Lab"}
    assert folder_named(None, "Ops") is None
    assert folder_by_id(folders, "f1") == {"id": "f1", "name": "Ops"}
    assert folder_by_id({"no": "list"}, "f1") is None
    items = [{"id": "a", "folderId": "f1"}, {"id": "b"}, {"id": "c", "folderId": None}]
    assert membership(items, ["a", "b", "c"]) == {"a": "f1", "b": None, "c": None}
    assert membership(None, ["a"]) == {}
    assert named([{"name": "x"}, "junk", {"name": "y", "id": 1}], "y") == {
        "name": "y",
        "id": 1,
    }
    assert named(None, "y") is None


def test_reorder_chord_per_platform():
    assert reorder_modifiers("darwin") == {"meta": True, "shift": True}
    assert reorder_modifiers("linux") == {"ctrl": True, "shift": True}
    assert reorder_modifiers("win32") == {"ctrl": True, "shift": True}


def test_test_ids_name_each_row_and_menu_entry():
    assert row_testid(TUNNEL, "t") == "tunnel-item-t"
    assert row_testid(SERVER, "s") == "server-item-s"
    assert more_testid(SERVER, "s") == "server-more-s"
    assert move_testid(TUNNEL, "t", "up") == "tunnel-more-move-up-t"
    assert move_folder_testid(TUNNEL, "t") == "tunnel-more-move-folder-t"
    assert move_folder_testid(SERVER, "s", "f") == "server-more-move-folder-s-f"
    assert folder_row_testid("f") == "service-folder-toggle-f"
    assert folder_more_testid("f") == "service-folder-more-f"
    assert folder_new_entry_testid("tunnel-local") == "context-folder-new-tunnel-local"
    assert folder_new_entry_testid("server-http") == "context-folder-new-server-http"
