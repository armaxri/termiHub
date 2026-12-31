"""Monitor folders, multi-select and bulk actions in the real app (#9954, from #9935).

#9935 gave the Network tools sidebar's Monitors list the folders, the
multi-selection and the bulk menu Services has. Rust (``monitor_folders``,
``http_monitor_storage``), store, sidebar and visual tests cover them; this
suite drives the built app and checks the store, the rendered rows and
``http-monitors.json`` after each step.

**The folders** (:meth:`TestMonitorFolders.test_folder_journey_survives_restart`):

1. A seeded ``http-monitors.json`` from before folders (no ``folders``, no
   ``folderId``) loads with every monitor at the top level.
2. The toolbar's **…** ▸ **New folder** makes a folder; **F2** renames it; its
   row menu's **New subfolder** nests another in it.
3. A monitor's row menu ▸ **Move to folder** puts one monitor in the folder and
   another in the subfolder. Closed, the folder hides both and counts them.
4. Folders, names, nesting, contents and the closed state survive a restart.
5. The folder's row menu ▸ **New monitor**, saved, lands the new monitor in
   that folder.
6. Deleting the subfolder (row menu ▸ **Delete**) keeps its monitor in the
   folder above it, once the Undo window ends.

**The bulk actions** (:meth:`TestMonitorFolders.test_bulk_actions`):

1. A click and Shift+Down select two monitors: the count line reads
   "2 selected".
2. The selection's menu: **Start 2** starts both stopped monitors, **Pause 2**
   pauses both, **Stop 2** stops both.
3. **Move 2 to folder ▸ <folder>** files both (``http-monitors.json`` records
   it).
4. **Delete 2 monitors…** asks once; one **Undo** brings both back. Deleted
   again and past the Undo window, both are gone from the file.

The bridge's click carries no modifier keys, so the range is the keyboard way
(#6838) a Shift+click shares: Shift+Down extends it. The selection's menu opens
by right-click, which leaves the selection as it is. The monitors check a
loopback HTTP server that answers ``200``, so a started one is up, not failing.
Seeds are written while the app is down. The pure helpers are tested app-free
at the bottom of the file. Marked ``integration``: the live class needs the
built test-bridge app.
"""

from __future__ import annotations

import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any, Iterator, Optional

import pytest

from termihub_harness import (
    LocalThreadingHTTPServer,
    NetworkToolsUi,
    SidebarUi,
    SystemTest,
)
from termihub_harness.store_versions import current_store_version
from termihub_harness.ui.network_tools import (
    MONITOR_FOLDERS_STATE,
    MONITORS_STATE,
    monitor_folder_row_testid,
    monitor_row_testid,
)

MONITORS_FILE = "http-monitors.json"

#: The shared folder parts: the name input, the folder row menu, the confirm.
NAME_INPUT = "inline-folder-name-input"
NAME_CONFIRM = "inline-folder-confirm"
CTX_NEW_SUBFOLDER = "context-folder-new-subfolder"
CTX_NEW_MONITOR = "context-folder-new-monitor"
CTX_FOLDER_DELETE = "context-folder-delete"
CONFIRM_DIALOG = "confirm-delete-dialog"
CONFIRM_DELETE = "confirm-delete-confirm"

#: The selection's count line (``SelectionCountLine``, prefix ``monitor-selection``).
SELECTION_COUNT = "monitor-selection-count"
#: The bulk menu (``useMonitorBulk``): ``monitor-bulk-<run id>``, the move
#: submenu and Delete.
BULK_START = "monitor-bulk-start"
BULK_PAUSE = "monitor-bulk-pause"
BULK_STOP = "monitor-bulk-stop"
BULK_MOVE = "monitor-bulk-move-folder"
BULK_DELETE = "monitor-bulk-delete"
#: The monitor delete's Undo toast (``deleteMonitorsWithUndo``);
#: ``showUndoToast`` tags its button ``<toast testid>-undo``.
MONITOR_UNDO_TOAST = "monitor-delete-undo-toast"
MONITOR_UNDO = f"{MONITOR_UNDO_TOAST}-undo"
#: How long a delete stays undoable (``UNDO_WINDOW_MS``, utils/undoableDelete.ts).
UNDO_WINDOW_S = 10.0

#: Seeded names, in the stored order.
NAMES = ("Shop", "Docs", "Status")


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(prefix: str, tag: str, count: int) -> list[str]:
    """``count`` monitor ids for one journey, unique per ``tag``."""
    return [f"monfold-{prefix}-{tag}-{i}" for i in range(count)]


def monitors_doc(
    ids: list[str], names: list[str], url: str, version: int
) -> dict[str, Any]:
    """``http-monitors.json`` from before #9935: no ``folders``, no ``folderId``.

    The app lists a stored monitor as stopped on launch, so none checks until a
    step starts it; ``url`` is the loopback server that answers ``200``.
    """
    return {
        "version": str(version),
        "monitors": [
            {
                "id": item_id,
                "name": name,
                "url": f"{url}/{item_id}",
                "intervalMs": 60_000,
                "method": "GET",
                "expectedStatus": 200,
                "timeoutMs": 5_000,
                "allowPrivateNetwork": True,
            }
            for item_id, name in zip(ids, names)
        ],
    }


def config_of(record: Any) -> dict[str, Any]:
    """A monitor's config: a store state keeps it in ``config``, the file not."""
    if not isinstance(record, dict):
        return {}
    config = record.get("config", record)
    return config if isinstance(config, dict) else {}


def membership(records: Any, ids: list[str]) -> dict[str, Optional[str]]:
    """``{id: folderId or None}`` for the ``ids`` found in states or stored configs."""
    if not isinstance(records, list):
        return {}
    out: dict[str, Optional[str]] = {}
    for record in records:
        config = config_of(record)
        if config.get("id") in ids:
            out[str(config["id"])] = config.get("folderId") or None
    return out


def ids_present(records: Any, ids: list[str]) -> list[str]:
    """The ``ids`` found in states or stored configs, in the order of ``ids``."""
    if not isinstance(records, list):
        return []
    found = {config_of(record).get("id") for record in records}
    return [i for i in ids if i in found]


def run_states(states: Any, ids: list[str]) -> dict[str, tuple[bool, bool]]:
    """``{id: (running, paused)}`` for the ``ids`` among the store's states."""
    if not isinstance(states, list):
        return {}
    return {
        str(config_of(s)["id"]): (bool(s.get("running")), bool(s.get("paused")))
        for s in states
        if isinstance(s, dict) and config_of(s).get("id") in ids
    }


def named(records: Any, name: str) -> Optional[dict[str, Any]]:
    """The config called ``name`` among states or stored configs, or ``None``."""
    if not isinstance(records, list):
        return None
    return next(
        (config_of(r) for r in records if config_of(r).get("name") == name), None
    )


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


def count_line(count: int) -> str:
    """The count line's words for ``count`` selected rows (``SelectionCountLine``)."""
    return f"{count} selected"


def delete_title(count: int) -> str:
    """The bulk delete's confirm title (``delete.title.many``)."""
    return f"Delete {count} monitors?"


def more_testid(monitor_id: str) -> str:
    """A monitor row's "…" button."""
    return f"monitor-more-{monitor_id}"


def move_folder_testid(monitor_id: str, folder_id: Optional[str] = None) -> str:
    """The row menu's Move to folder trigger, or its entry for ``folder_id``."""
    base = f"monitor-menu-folder-{monitor_id}"
    return base if folder_id is None else f"{base}-{folder_id}"


def bulk_move_entry_testid(folder_id: str) -> str:
    """The bulk menu's Move N to folder entry for ``folder_id``."""
    return f"monitor-bulk-move-folder-{folder_id}"


def folder_more_testid(folder_id: str) -> str:
    """A Monitors folder row's "…" button."""
    return f"monitor-folder-more-{folder_id}"


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.fixture
def http_target() -> Iterator[str]:
    """A loopback HTTP server answering ``200``: the monitors' target URL."""

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 (stdlib naming)
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *_args):  # silence per-request stderr logging
            pass

    server = LocalThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.integration
class TestMonitorFolders(NetworkToolsUi, SidebarUi, SystemTest):
    """File monitors in folders and act on several at once; it survives a restart."""

    #: The row whose menu :meth:`_right_click` opened last.
    _menu_row = ""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a menu or the confirm open; the next reseeds.
        self.driver.close_menus()

    # ── seeding and reading ──────────────────────────────────────────────────
    def _seed(self, url: str, count: int) -> tuple[list[str], list[str]]:
        """``count`` stopped top-level monitors, written while the app is down."""
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids("m", tag, count)
        names = [f"{name} {tag}" for name in NAMES[:count]]
        doc = monitors_doc(ids, names, url, current_store_version(MONITORS_FILE))

        def write() -> None:
            (Path(self.config_dir) / MONITORS_FILE).write_text(
                json.dumps(doc, indent=2), encoding="utf-8"
            )

        self.restart_app(between=write)
        self.open_network_tools_sidebar()
        self._rows_shown(ids, True, "the seed")
        return ids, names

    def _file(self) -> dict[str, Any]:
        try:
            doc = json.loads(
                (Path(self.config_dir) / MONITORS_FILE).read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return {}
        return doc if isinstance(doc, dict) else {}

    def _expect_members(
        self, expected: dict[str, Optional[str]], after: str, *, timeout: float = 0
    ) -> None:
        """The store and the file both put the monitors in the ``expected`` folders."""
        ids = list(expected)
        extra = {"timeout": timeout} if timeout else {}
        self.wait(
            lambda: membership(self.driver.get_state(MONITORS_STATE), ids) == expected,
            what=f"the store to file the monitors as {expected} after {after}",
            **extra,
        )
        self.wait(
            lambda: membership(self._file().get("monitors"), ids) == expected,
            what=f"{MONITORS_FILE} to file them as {expected} after {after}",
        )

    def _expect_present(self, ids: list[str], expected: list[str], after: str) -> None:
        """The store and the file both hold exactly ``expected`` of ``ids``."""
        self.wait(
            lambda: ids_present(self.driver.get_state(MONITORS_STATE), ids) == expected,
            what=f"the store to hold the monitors {expected} after {after}",
        )
        self.wait(
            lambda: ids_present(self._file().get("monitors"), ids) == expected,
            what=f"{MONITORS_FILE} to hold {expected} after {after}",
        )

    def _expect_folder(self, folder_id: str, after: str, **fields: Any) -> None:
        """The store and the file both hold the folder with ``fields``."""

        def matches(folder: Optional[dict[str, Any]]) -> bool:
            return folder is not None and all(
                folder.get(k) == v for k, v in fields.items()
            )

        self.wait(
            lambda: matches(
                folder_by_id(self.driver.get_state(MONITOR_FOLDERS_STATE), folder_id)
            ),
            what=f"the store's folder {fields} after {after}",
        )
        self.wait(
            lambda: matches(folder_by_id(self._file().get("folders"), folder_id)),
            what=f"{MONITORS_FILE}'s folder {fields} after {after}",
        )

    def _expect_runs(
        self, ids: list[str], running: bool, paused: bool, after: str
    ) -> None:
        """Every monitor of ``ids`` is ``running`` and ``paused`` in the store."""
        expected = dict.fromkeys(ids, (running, paused))
        self.wait(
            lambda: run_states(self.driver.get_state(MONITORS_STATE), ids) == expected,
            what=f"the monitors {ids} to be running={running}, paused={paused} "
            f"after {after}",
        )

    def _level(self, test_id: str) -> Optional[str]:
        return self.driver.get_attribute(test_id, "aria-level")

    def _expect_level(self, monitor_id: str, level: int, after: str) -> None:
        """The monitor's row stands at tree level ``level`` (1 = the top)."""
        row = monitor_row_testid(monitor_id)
        self.wait(
            lambda: self._level(row) == str(level),
            what=f"the row {row} at level {level} after {after}",
        )

    def _rows_shown(self, ids: list[str], shown: bool, after: str) -> None:
        for monitor_id in ids:
            row = monitor_row_testid(monitor_id)
            self.wait(
                lambda r=row: self.driver.exists(r) == shown,
                what=f"the row {row} to {'show' if shown else 'go'} after {after}",
            )

    def _expanded(self, folder_id: str) -> bool:
        return (
            self.driver.get_attribute(
                monitor_folder_row_testid(folder_id), "aria-expanded"
            )
            == "true"
        )

    # ── folder gestures ──────────────────────────────────────────────────────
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

    def _name_folder(self, name: str) -> str:
        """Type ``name`` in the open folder name input and confirm; the folder's id."""
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="the folder name input")
        self.driver.type(NAME_INPUT, name)
        self.driver.click(NAME_CONFIRM)
        folder = self.wait(
            lambda: folder_named(self.driver.get_state(MONITOR_FOLDERS_STATE), name),
            what=f"the Monitors folder {name!r} in the store",
        )
        return str(folder["id"])

    def _create_folder(self, name: str) -> str:
        """The toolbar's "…" ▸ New folder, named ``name``."""
        self.request_new_monitor_folder()
        return self._name_folder(name)

    def _create_subfolder(self, parent_id: str, name: str) -> str:
        """The folder row menu's New subfolder, named ``name``."""
        self._row_menu(
            monitor_folder_row_testid(parent_id),
            folder_more_testid(parent_id),
            [CTX_NEW_SUBFOLDER],
        )
        return self._name_folder(name)

    def _rename_with_f2(self, folder_id: str, name: str) -> None:
        row = monitor_folder_row_testid(folder_id)
        self.driver.press_key("F2", row)
        self.wait(lambda: self.driver.exists(NAME_INPUT), what="F2 to start the rename")
        self.driver.type(NAME_INPUT, name)
        self.driver.press_key("Enter", NAME_INPUT)
        self.wait(
            lambda: not self.driver.exists(NAME_INPUT), what="Enter to end the rename"
        )
        self.wait(lambda: self.driver.exists(row), what="the renamed folder row")

    def _move_to_folder(self, monitor_id: str, folder_id: str) -> None:
        """Row "…" ▸ Move to folder ▸ ``folder_id``."""
        self._row_menu(
            monitor_row_testid(monitor_id),
            more_testid(monitor_id),
            [move_folder_testid(monitor_id), move_folder_testid(monitor_id, folder_id)],
        )

    def _toggle(self, folder_id: str, expanded: bool) -> None:
        """Click the folder row until it is ``expanded``."""
        row = monitor_folder_row_testid(folder_id)
        self.wait(lambda: self.driver.exists(row), what=f"the folder row {row}")
        if self._expanded(folder_id) != expanded:
            self.driver.click(row)
        self.wait(
            lambda: self._expanded(folder_id) == expanded,
            what=f"the folder to {'open' if expanded else 'close'}",
        )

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

    # ── selection gestures ───────────────────────────────────────────────────
    def _select_range(self, ids: list[str]) -> None:
        """Click the first row, then Shift+Down onto each next one (neighbours).

        The click also opens that monitor's page; the keys go to the row.
        """
        rows = [monitor_row_testid(i) for i in ids]
        self.wait(lambda: self.driver.exists(rows[0]), what=f"the row {rows[0]}")
        self.driver.click(rows[0])
        for previous in rows[:-1]:
            self.driver.press_key("ArrowDown", previous, shift=True)
        self._expect_selection(ids, ids, "a range")

    def _expect_selection(
        self, ids: list[str], selected: list[str], after: str
    ) -> None:
        """The count line and the rows' ``aria-selected`` show ``selected``."""
        rows = [monitor_row_testid(i) for i in ids]
        chosen = [monitor_row_testid(i) for i in selected]
        if len(selected) > 1:
            words = count_line(len(selected))
            self.wait(
                lambda: words in (self.driver.get_text(SELECTION_COUNT) or ""),
                what=f"the count line to read {words!r} after {after}",
            )
        else:
            self.wait(
                lambda: not self.driver.exists(SELECTION_COUNT),
                what=f"the count line to go after {after}",
            )
        self.wait(
            lambda: (
                [
                    r
                    for r in rows
                    if self.driver.get_attribute(r, "aria-selected") == "true"
                ]
                == chosen
            ),
            what=f"the rows {chosen} (only) to be selected after {after}",
        )

    def _right_click(self, monitor_id: str) -> None:
        """Open the row's menu by right-click, which leaves the selection as it is."""
        self._menu_row = monitor_row_testid(monitor_id)
        self.driver.context_menu(self._menu_row)

    def _bulk_entry(self, entry: str, label: str) -> None:
        """Check the open menu's ``entry`` reads ``label`` and click it.

        A re-render can close the menu before the click; it is opened once more
        then.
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

    def _bulk_run(self, ids: list[str], entry: str, label: str) -> None:
        """Select ``ids`` and pick the bulk menu's run item ``entry`` (``label``)."""
        self._select_range(ids)
        self._right_click(ids[0])
        self._bulk_entry(entry, label)
        self.driver.close_menus()

    # ── the folders ──────────────────────────────────────────────────────────
    def test_folder_journey_survives_restart(self, http_target: str):
        ids, _names = self._seed(http_target, 3)
        in_folder, in_sub, at_top = ids
        tag = uuid.uuid4().hex[:6]

        # 1. A file from before folders: every monitor at the top, no folder.
        assert not self.driver.get_state(MONITOR_FOLDERS_STATE)
        self._expect_members(dict.fromkeys(ids), "loading a file from before #9935")
        for monitor_id in ids:
            self._expect_level(monitor_id, 1, "loading a file from before #9935")
        assert "folders" not in self._file(), "loading the file wrote folders"

        # 2. The toolbar's "…" ▸ New folder, renamed with F2, and a subfolder.
        folder_id = self._create_folder(f"Ops {tag}")
        self._expect_folder(folder_id, "New folder", name=f"Ops {tag}", parentId=None)
        renamed = f"Lab {tag}"
        self._rename_with_f2(folder_id, renamed)
        self._expect_folder(folder_id, "F2", name=renamed)
        sub_name = f"Inner {tag}"
        sub_id = self._create_subfolder(folder_id, sub_name)
        self._expect_folder(sub_id, "New subfolder", name=sub_name, parentId=folder_id)

        # 3. Move to folder: one monitor into the folder, one into the subfolder.
        self._move_to_folder(in_folder, folder_id)
        self._move_to_folder(in_sub, sub_id)
        expected = {in_folder: folder_id, in_sub: sub_id, at_top: None}
        self._expect_members(expected, "Move to folder")
        self._toggle(folder_id, True)
        self._toggle(sub_id, True)
        self._expect_level(in_folder, 2, "Move to folder")
        self._expect_level(in_sub, 3, "Move to folder")
        self._expect_level(at_top, 1, "Move to folder")

        # Closed, the folder hides both its monitors and counts them.
        self._toggle(folder_id, False)
        self._rows_shown([in_folder, in_sub], False, "closing the folder")
        self._rows_shown([at_top], True, "closing the folder")
        row = monitor_folder_row_testid(folder_id)
        self.wait(
            lambda: (self.driver.get_text(f"{row}-count") or "").strip() == "2",
            what="the closed folder to count its two monitors",
        )
        self._expect_folder(folder_id, "closing the folder", isExpanded=False)

        # 4. It all survives a restart.
        self.restart_app()
        self.open_network_tools_sidebar()
        self.wait(
            lambda: self.driver.exists(row), what="the folder row after a restart"
        )
        self._expect_folder(
            folder_id, "a restart", name=renamed, parentId=None, isExpanded=False
        )
        self._expect_folder(sub_id, "a restart", name=sub_name, parentId=folder_id)
        assert not self._expanded(folder_id), "the folder came back open"
        self._expect_members(expected, "a restart")
        self._rows_shown([in_folder, in_sub], False, "a restart")
        self._rows_shown([at_top], True, "a restart")

        # 5. The folder's row menu ▸ New monitor, saved, lands in the folder.
        self._toggle(folder_id, True)
        self._row_menu(row, folder_more_testid(folder_id), [CTX_NEW_MONITOR])
        made_name = f"Made here {tag}"
        self.fill_and_start_http_monitor(
            f"{http_target}/made", allow_private_network=True, name=made_name
        )
        made = self.wait(
            lambda: named(self.driver.get_state(MONITORS_STATE), made_name),
            what=f"the monitor {made_name!r} in the store",
        )
        made_id = str(made["id"])
        self._expect_members({made_id: folder_id}, "its save")
        self._expect_level(made_id, 2, "its save")
        # The seeded monitors stay where they were.
        self._expect_members(expected, "the new monitor")

        # 6. Deleting the subfolder keeps its monitor in the folder above it.
        self._toggle(sub_id, True)
        self._row_menu(
            monitor_folder_row_testid(sub_id),
            folder_more_testid(sub_id),
            [CTX_FOLDER_DELETE],
        )
        self._confirm([sub_name])
        self.wait(
            lambda: not self.driver.exists(monitor_folder_row_testid(sub_id)),
            what="the subfolder row to go",
        )
        moved_up = {in_folder: folder_id, in_sub: folder_id, at_top: None}
        self._expect_members(
            moved_up, "the subfolder's delete", timeout=UNDO_WINDOW_S + 20
        )
        self.wait(
            lambda: folder_by_id(self._file().get("folders"), sub_id) is None,
            what="the subfolder off disk",
        )
        self._expect_folder(folder_id, "the subfolder's delete", name=renamed)
        self._expect_level(in_sub, 2, "the subfolder's delete")

    # ── the bulk actions ─────────────────────────────────────────────────────
    def test_bulk_actions(self, http_target: str):
        ids, names = self._seed(http_target, 2)
        tag = uuid.uuid4().hex[:6]
        # The folder the selection moves to: the toolbar's "…" ▸ New folder.
        folder_id = self._create_folder(f"Bulk {tag}")
        self._rows_shown(ids, True, "New folder")

        # 1. A click and Shift+Down select both: "2 selected".
        self._select_range(ids)

        # 2. Start 2 starts both stopped monitors; Pause 2 pauses both; Stop 2
        # stops both.
        self._expect_runs(ids, False, False, "the seed")
        self._bulk_run(ids, BULK_START, "Start 2")
        self._expect_runs(ids, True, False, "Start 2")
        self._bulk_run(ids, BULK_PAUSE, "Pause 2")
        self._expect_runs(ids, True, True, "Pause 2")
        self._bulk_run(ids, BULK_STOP, "Stop 2")
        self._expect_runs(ids, False, False, "Stop 2")

        # 3. Move 2 to folder files both.
        self._select_range(ids)
        self._right_click(ids[0])
        self._bulk_entry(BULK_MOVE, "Move 2 to folder")
        self._pick(bulk_move_entry_testid(folder_id))
        self._expect_members(dict.fromkeys(ids, folder_id), "Move 2 to folder")
        self._expect_selection(ids, [], "the bulk move")
        self._toggle(folder_id, True)
        for monitor_id in ids:
            self._expect_level(monitor_id, 2, "Move 2 to folder")

        # 4. Delete 2 monitors asks once; one Undo brings both back.
        self._select_range(ids)
        self._right_click(ids[0])
        self._bulk_entry(BULK_DELETE, "Delete 2 monitors")
        self._confirm([delete_title(2), *names])
        self._rows_shown(ids, False, "the bulk delete")
        self.wait(lambda: self.driver.exists(MONITOR_UNDO), what="the Undo toast")
        self.driver.click(MONITOR_UNDO)
        self._rows_shown(ids, True, "the Undo")
        self._expect_present(ids, ids, "the Undo")
        self._expect_members(dict.fromkeys(ids, folder_id), "the Undo")

        # Deleted again and past the Undo window, both are gone from the file.
        self._select_range(ids)
        self._right_click(ids[0])
        self._bulk_entry(BULK_DELETE, "Delete 2 monitors")
        self._confirm([delete_title(2)])
        self._rows_shown(ids, False, "the second bulk delete")
        self.wait(
            lambda: ids_present(self._file().get("monitors"), ids) == [],
            timeout=UNDO_WINDOW_S + 20,
            what=f"{MONITORS_FILE} to drop both once the Undo window ends",
        )
        # The folder stays, empty.
        self._expect_folder(folder_id, "the bulk delete", name=f"Bulk {tag}")


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_seed_ids_are_unique_per_tag_and_prefix():
    assert len(set(seed_ids("m", "a", 3))) == 3
    assert not set(seed_ids("m", "a", 3)) & set(seed_ids("m", "b", 3))
    assert not set(seed_ids("m", "a", 2)) & set(seed_ids("n", "a", 2))


def test_the_seed_is_from_before_folders():
    doc = monitors_doc(["a", "b"], ["A", "B"], "http://127.0.0.1:1", 1)
    assert doc["version"] == "1"
    assert "folders" not in doc
    assert all("folderId" not in m for m in doc["monitors"])
    assert [m["url"] for m in doc["monitors"]] == [
        "http://127.0.0.1:1/a",
        "http://127.0.0.1:1/b",
    ]
    assert all(m["allowPrivateNetwork"] is True for m in doc["monitors"])


def test_records_are_read_from_states_and_stored_configs():
    states = [
        {"config": {"id": "a", "folderId": "f", "name": "A"}, "running": True},
        "junk",
        {"config": {"id": "b", "name": "B"}, "running": False, "paused": False},
    ]
    stored = [{"id": "a", "folderId": None}, {"id": "b", "folderId": "f"}]
    assert membership(states, ["a", "b"]) == {"a": "f", "b": None}
    assert membership(stored, ["a", "b"]) == {"a": None, "b": "f"}
    assert membership(None, ["a"]) == {}
    assert ids_present(states, ["b", "a", "c"]) == ["b", "a"]
    assert ids_present(None, ["a"]) == []
    assert run_states(states, ["a", "b"]) == {"a": (True, False), "b": (False, False)}
    assert run_states(None, ["a"]) == {}
    assert named(states, "B") == {"id": "b", "name": "B"}
    assert named(stored, "Z") is None
    assert config_of("junk") == {}


def test_folder_lookups():
    folders = [{"id": "f1", "name": "Ops"}, "junk", {"id": "f2", "name": "Lab"}]
    assert folder_named(folders, "Lab") == {"id": "f2", "name": "Lab"}
    assert folder_named(None, "Ops") is None
    assert folder_by_id(folders, "f1") == {"id": "f1", "name": "Ops"}
    assert folder_by_id({"no": "list"}, "f1") is None


def test_the_words_the_app_shows():
    assert count_line(2) == "2 selected"
    assert delete_title(2) == "Delete 2 monitors?"


def test_testid_builders():
    assert monitor_row_testid("m") == "monitor-row-m"
    assert monitor_folder_row_testid("f") == "monitor-folder-toggle-f"
    assert more_testid("m") == "monitor-more-m"
    assert move_folder_testid("m") == "monitor-menu-folder-m"
    assert move_folder_testid("m", "f") == "monitor-menu-folder-m-f"
    assert bulk_move_entry_testid("f") == "monitor-bulk-move-folder-f"
    assert folder_more_testid("f") == "monitor-folder-more-f"
