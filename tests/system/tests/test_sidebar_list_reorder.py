"""Reorder sidebar lists in the real app (#7978, #8036).

#7906 gave automations, workspaces and schedules the one reorder of the
Connections tree, and #7977 gave it to the Network monitors list and the
Favorites group: drag a row onto another, Ctrl/Cmd+Shift+Up/Down on the focused
row, or the row menu's **Move up** / **Move down**. Each move goes through the
list's ``reorder_*`` command, which stores the full order (the monitors in
``http-monitors.json``, the favorites' row keys as ``favoritesOrder`` in
``settings.json``). Unit, component and Rust tests cover the moves, the store
and the persistence; this suite drives the real app.

For each list it seeds three items in an order that is *not* alphabetical
(written while the app is down, so the relaunch loads them), then:

1. moves the last row up with the reorder keys,
2. moves the first row down with its row menu,
3. drags one row onto another, with the drop line (``.ui-row--reorder-over``)
   on the target while the pointer is held,

and after each move checks the order three ways: the store (for the favorites,
the settings region's ``favoritesOrder``), the rendered rows (top to bottom) and
the file on disk. It then restarts the app and checks that the order survived.

The favorites are three starred saved connections whose tree order differs from
the seeded ``favoritesOrder``, so a group that ignored the stored order fails
at the seed check.

The pure helpers (seed documents, order readers, the expected moves) are tested
app-free at the bottom of the file. Marked ``integration``: the live class
needs the built test-bridge app.
"""

from __future__ import annotations

import json
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import (
    SETTINGS_REGION,
    AutomationSidebarUi,
    NetworkToolsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
)
from termihub_harness.saved_connections import load_store, write_store
from termihub_harness.store_versions import current_store_version
from termihub_harness.ui.favorites import saved_favorite_key

#: ``AutomationStore::CURRENT_VERSION`` forwards its constant, so
#: ``current_store_version`` cannot read it (``automations/store.rs``).
AUTOMATIONS_VERSION = "1"
#: The class every reorderable row shows while a drag it takes is over it.
DROP_LINE = "ui-row--reorder-over"
STAMP = "2026-01-01T00:00:00+00:00"


@dataclass(frozen=True)
class ListSpec:
    """One reorderable sidebar list: where it is stored, shown and moved."""

    #: The list's name in messages.
    label: str
    #: Its store file in the config directory, and the list's key in it.
    file: str
    key: str
    #: The app-store key the bridge reads.
    state: str
    #: Test-id prefixes of a row and of its "…" button.
    row: str
    more: str
    #: The row menu's move entry, ``{d}`` = ``up``/``down``, ``{id}`` = the id.
    move: str

    def row_id(self, item_id: str) -> str:
        return f"{self.row}{item_id}"

    def more_id(self, item_id: str) -> str:
        return f"{self.more}{item_id}"

    def move_id(self, item_id: str, direction: str) -> str:
        return self.move.format(d=direction, id=item_id)


AUTOMATIONS = ListSpec(
    label="automations",
    file="automations.json",
    key="automations",
    state="automations",
    row="automation-item-",
    more="automation-more-",
    move="automation-menu-move-{d}-{id}",
)
WORKSPACES = ListSpec(
    label="workspaces",
    file="workspaces.json",
    key="workspaces",
    state="workspaces",
    row="workspace-item-",
    more="workspace-more-",
    move="workspace-move-{d}-{id}",
)
SCHEDULES = ListSpec(
    label="schedules",
    file="schedules.json",
    key="schedules",
    state="schedules",
    row="schedule-item-",
    more="schedule-more-",
    move="schedule-menu-move-{d}-{id}",
)
#: HTTP monitors (#7977): the bridge lists their states, each id in ``config``.
MONITORS = ListSpec(
    label="network monitors",
    file="http-monitors.json",
    key="monitors",
    state="httpMonitors",
    row="monitor-row-",
    more="monitor-more-",
    move="monitor-menu-move-{d}-{id}",
)
#: The Favorites group (#7977): its "ids" are the rows' keys
#: (``saved:<connection id>``), stored in settings, read from the settings region.
FAVORITES = ListSpec(
    label="favorites",
    file="settings.json",
    key="favoritesOrder",
    state="favoritesOrder",
    row="favorite-item-",
    more="favorite-more-",
    move="favorite-move-{d}-{id}",
)

#: Seeded names, in the seeded order: not alphabetical, so a list that sorted
#: by name instead of keeping the stored order fails at once.
NAMES = ("Zulu", "Alpha", "Mike")


# ── Pure helpers (tested app-free below) ─────────────────────────────────────
def seed_ids(tag: str) -> list[str]:
    """Three item ids for one journey, unique per ``tag``."""
    return [f"reorder-{tag}-{i}" for i in range(len(NAMES))]


def automations_doc(ids: list[str]) -> dict[str, Any]:
    """``automations.json`` holding one send-command automation per id."""
    return {
        "version": AUTOMATIONS_VERSION,
        "automations": [
            {
                "id": item_id,
                "name": f"{name} {item_id[-1]}",
                "steps": [{"kind": "send-command", "command": f"echo {item_id}"}],
                "triggers": [],
                "createdAt": STAMP,
                "updatedAt": STAMP,
            }
            for item_id, name in zip(ids, NAMES)
        ],
    }


def workspaces_doc(ids: list[str], version: int) -> dict[str, Any]:
    """``workspaces.json`` holding one empty single-group workspace per id."""
    return {
        "version": str(version),
        "workspaces": [
            {
                "id": item_id,
                "name": f"{name} {item_id[-1]}",
                "tabGroups": [{"name": "Main", "layout": {"type": "leaf", "tabs": []}}],
            }
            for item_id, name in zip(ids, NAMES)
        ],
    }


def schedules_doc(
    ids: list[str], automation_ids: list[str], version: int
) -> dict[str, Any]:
    """``schedules.json`` holding one disabled schedule per id.

    Each runs one of ``automation_ids`` on a saved connection that does not
    exist: the row shows "Cannot run", which a reorder does not care about, and
    a disabled schedule never fires.
    """
    return {
        "version": str(version),
        "paused": False,
        "schedules": [
            {
                "id": item_id,
                "name": f"{name} {item_id[-1]}",
                "action": {"kind": "automation", "automationId": automation_id},
                "targets": {
                    "kind": "connections",
                    "connectionIds": ["reorder-missing"],
                },
                "rule": {"kind": "interval", "everyMinutes": 60},
                "enabled": False,
                "createdAt": STAMP,
                "updatedAt": STAMP,
            }
            for item_id, automation_id, name in zip(ids, automation_ids, NAMES)
        ],
    }


def monitors_doc(ids: list[str], version: int) -> dict[str, Any]:
    """``http-monitors.json`` holding one monitor per id.

    The app lists a stored monitor as stopped on launch, so these never check;
    their URL is a closed loopback port all the same.
    """
    return {
        "version": str(version),
        "monitors": [
            {
                "id": item_id,
                "name": f"{name} {item_id[-1]}",
                "url": f"http://127.0.0.1:9/{item_id}",
                "intervalMs": 60_000,
                "method": "GET",
                "expectedStatus": 200,
                "timeoutMs": 5_000,
                "allowPrivateNetwork": True,
            }
            for item_id, name in zip(ids, NAMES)
        ],
    }


def favorite_names(tag: str) -> list[str]:
    """Three saved-connection names for one journey, in the seeded order."""
    return [f"{name} {tag}" for name in NAMES]


def starred_connections(names: list[str]) -> list[dict[str, Any]]:
    """Starred root connections named ``names``, in the *reverse* tree order.

    Reversed, so the group's own order (tree order) is not the seeded
    ``favoritesOrder``: only a group that keeps the stored order shows the seed.
    """
    return [
        {
            "type": "connection",
            "name": name,
            "config": {"type": "local", "config": {}},
            "favorite": True,
        }
        for name in reversed(names)
    ]


def with_starred(
    doc: Optional[dict[str, Any]], names: list[str], version: int
) -> dict[str, Any]:
    """``connections.json`` ``doc`` (or a new one) with the starred ``names`` added."""
    base = (
        doc
        if isinstance(doc, dict)
        else {"version": str(version), "children": [], "agents": []}
    )
    children = base.get("children") if isinstance(base.get("children"), list) else []
    return {**base, "children": [*children, *starred_connections(names)]}


def item_id(item: Any) -> Optional[str]:
    """The id of a list item: a key string, a record's ``id``, or its ``config.id``."""
    if isinstance(item, str):
        return item
    if not isinstance(item, dict):
        return None
    if "id" in item:
        return item.get("id")
    config = item.get("config")
    return config.get("id") if isinstance(config, dict) else None


def ids_in(items: Any, wanted: list[str]) -> list[str]:
    """The ids of ``items`` (store entries, stored records or keys) in ``wanted``, in order."""
    if not isinstance(items, list):
        return []
    found = [item_id(item) for item in items]
    return [i for i in found if i in wanted]


def stored_order(doc: Any, key: str, wanted: list[str]) -> list[str]:
    """The order of ``wanted`` ids in a parsed store file's ``key`` list."""
    return ids_in(doc.get(key) if isinstance(doc, dict) else None, wanted)


def rendered_order(tops: dict[str, Optional[float]]) -> list[str]:
    """The ids whose row is rendered (a ``top``), top to bottom."""
    shown = [(top, item_id) for item_id, top in tops.items() if top is not None]
    return [item_id for _, item_id in sorted(shown)]


def has_drop_line(observed: Any, row: str) -> bool:
    """Whether ``row`` carried the drop line in a ``drag_to(observe=…)`` snapshot."""
    snap = (observed or {}).get(row) or {}
    classes = (snap.get("attributes") or {}).get("class") or ""
    return bool(snap.get("exists")) and DROP_LINE in classes.split()


def move(order: list[str], item_id: str, new_index: int) -> list[str]:
    """``order`` with ``item_id`` moved to ``new_index`` (as ``applyReorderMove``)."""
    out = [i for i in order if i != item_id]
    out.insert(new_index, item_id)
    return out


def reorder_modifiers(platform: str = sys.platform) -> dict[str, bool]:
    """The reorder chord's modifiers: Cmd+Shift on macOS, Ctrl+Shift elsewhere."""
    return (
        {"meta": True, "shift": True}
        if platform == "darwin"
        else {"ctrl": True, "shift": True}
    )


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestSidebarListReorder(
    AutomationSidebarUi, NetworkToolsUi, SettingsUi, SidebarUi, SystemTest
):
    """Keys, row menu and drag reorder each list; the order survives a restart."""

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave a row menu open; the next attempt reseeds.
        self.driver.close_menus()

    # ── seeding ──────────────────────────────────────────────────────────────
    def _write(self, name: str, doc: dict[str, Any]) -> None:
        (Path(self.config_dir) / name).write_text(
            json.dumps(doc, indent=2), encoding="utf-8"
        )

    def _seed(self, spec: ListSpec) -> list[str]:
        """Write three items of ``spec``'s list while the app is down; return their ids."""
        tag = uuid.uuid4().hex[:8]
        ids = seed_ids(tag)

        def write() -> None:
            if spec is MONITORS:
                self._write(
                    spec.file, monitors_doc(ids, current_store_version(spec.file))
                )
            elif spec is AUTOMATIONS:
                self._write(spec.file, automations_doc(ids))
            elif spec is WORKSPACES:
                self._write(
                    spec.file, workspaces_doc(ids, current_store_version(spec.file))
                )
            else:
                # Each schedule runs an automation that exists.
                automation_ids = seed_ids(f"{tag}-a")
                self._write(AUTOMATIONS.file, automations_doc(automation_ids))
                self._write(
                    spec.file,
                    schedules_doc(
                        ids, automation_ids, current_store_version(spec.file)
                    ),
                )

        self.restart_app(between=write)
        return ids

    def _seed_favorites(self) -> list[str]:
        """Star three saved connections and store their order; return their keys."""
        names = favorite_names(uuid.uuid4().hex[:8])
        # A root connection's id is its name (``compute_connection_id``).
        keys = [saved_favorite_key(name) for name in names]

        def write() -> None:
            doc = load_store(self.config_dir)
            write_store(
                self.config_dir,
                with_starred(doc, names, current_store_version("connections.json")),
            )
            self.write_settings_file(favoritesOrder=keys)

        self.restart_app(between=write)
        return keys

    # ── showing ──────────────────────────────────────────────────────────────
    def _show(self, spec: ListSpec) -> None:
        if spec is FAVORITES:
            self.switch_to_connections_sidebar()
        elif spec is MONITORS:
            self.open_network_tools_sidebar()
        elif spec is WORKSPACES:
            self._ensure_sidebar("workspaces", "activity-bar-workspaces")
        elif spec is SCHEDULES:
            self.open_automation_schedules()
        else:
            self.show_automations()

    # ── reading the order ────────────────────────────────────────────────────
    def _store_order(self, spec: ListSpec, ids: list[str]) -> list[str]:
        if spec is FAVORITES:
            region = self.projection_region_cache(SETTINGS_REGION)
            return ids_in(region.get(spec.state), ids)
        return ids_in(self.driver.get_state(spec.state), ids)

    def _rendered_order(self, spec: ListSpec, ids: list[str]) -> list[str]:
        tops: dict[str, Optional[float]] = {}
        for item_id in ids:
            row = spec.row_id(item_id)
            if not self.driver.exists(row):
                tops[item_id] = None
                continue
            rect = self.driver.measure_element(row).get("rect") or {}
            tops[item_id] = rect.get("y") if rect.get("height") else None
        return rendered_order(tops)

    def _file_order(self, spec: ListSpec, ids: list[str]) -> list[str]:
        try:
            doc = json.loads(
                (Path(self.config_dir) / spec.file).read_text(encoding="utf-8")
            )
        except (OSError, ValueError):
            return []
        return stored_order(doc, spec.key, ids)

    def _expect(
        self, spec: ListSpec, ids: list[str], expected: list[str], after: str
    ) -> None:
        """The store, the rows and the file all show ``expected``."""
        self.wait(
            lambda: self._store_order(spec, ids) == expected,
            what=f"the {spec.label} store order {expected} after {after}",
        )
        self.wait(
            lambda: self._rendered_order(spec, ids) == expected,
            what=f"the {spec.label} rows in the order {expected} after {after}",
        )
        self.wait(
            lambda: self._file_order(spec, ids) == expected,
            what=f"{spec.file} to store the order {expected} after {after}",
        )

    # ── moving ───────────────────────────────────────────────────────────────
    def _move_with_keys(self, spec: ListSpec, item_id: str, key: str) -> None:
        """Ctrl/Cmd+Shift+``key`` on the focused row."""
        self.driver.press_key(key, spec.row_id(item_id), **reorder_modifiers())

    def _move_with_menu(self, spec: ListSpec, item_id: str, direction: str) -> None:
        """The row's "…" menu → Move up / Move down."""
        row, more, item = (
            spec.row_id(item_id),
            spec.more_id(item_id),
            spec.move_id(item_id, direction),
        )
        # "…" only shows on a hovered, focused or selected row.
        self.driver.force_hover(row)
        try:
            self.wait(lambda: self.driver.exists(more), what=f'the "…" button of {row}')
            self.driver.click(more)
            self.wait(lambda: self.driver.exists(item), what=f"the menu entry {item}")
            self.driver.click(item)
        finally:
            self.driver.force_hover(None)
        self.wait(lambda: not self.driver.exists(item), what="the row menu to close")

    def _move_with_drag(self, spec: ListSpec, item_id: str, onto: str) -> None:
        """Drag ``item_id``'s row onto ``onto``'s; the drop line shows on the target."""
        target = spec.row_id(onto)
        observed = self.driver.drag_to(spec.row_id(item_id), target, observe=[target])
        assert has_drop_line(observed, target), (
            f"the {spec.label} row {target} showed no drop line ({DROP_LINE}) "
            f"while a row was dragged over it: {observed!r}"
        )

    # ── the journey ──────────────────────────────────────────────────────────
    def _journey(self, spec: ListSpec) -> None:
        ids = self._seed_favorites() if spec is FAVORITES else self._seed(spec)
        first, second, third = ids
        self._show(spec)
        order = list(ids)
        self._expect(spec, ids, order, "the seed")

        # 1. Keys: the last row one place up.
        self._move_with_keys(spec, third, "ArrowUp")
        order = move(order, third, 1)  # first, third, second
        self._expect(spec, ids, order, "Ctrl/Cmd+Shift+ArrowUp")

        # 2. Menu: the first row one place down.
        self._move_with_menu(spec, first, "down")
        order = move(order, first, 1)  # third, first, second
        self._expect(spec, ids, order, "Move down")

        # 3. Drag: the last row onto the first takes its place.
        self._move_with_drag(spec, second, third)
        order = move(order, second, 0)  # second, third, first
        self._expect(spec, ids, order, "a drag")

        # 4. The order survives a restart.
        self.restart_app()
        self._show(spec)
        self._expect(spec, ids, order, "a restart")

    def test_automations_keep_their_order(self):
        self._journey(AUTOMATIONS)

    def test_workspaces_keep_their_order(self):
        self._journey(WORKSPACES)

    def test_schedules_keep_their_order(self):
        self._journey(SCHEDULES)

    def test_network_monitors_keep_their_order(self):
        self._journey(MONITORS)

    def test_favorites_keep_their_order(self):
        self._journey(FAVORITES)


# ── App-free tests of the helpers ────────────────────────────────────────────
def test_the_seed_is_not_alphabetical():
    assert list(NAMES) != sorted(NAMES)


def test_seed_ids_are_unique_per_tag():
    assert len(set(seed_ids("a"))) == 3
    assert not set(seed_ids("a")) & set(seed_ids("b"))


def test_seed_documents_keep_the_given_order():
    ids = seed_ids("x")
    assert stored_order(automations_doc(ids), "automations", ids) == ids
    assert stored_order(workspaces_doc(ids, 2), "workspaces", ids) == ids
    doc = schedules_doc(ids, seed_ids("y"), 3)
    assert stored_order(doc, "schedules", ids) == ids
    assert doc["version"] == "3"
    assert all(s["enabled"] is False for s in doc["schedules"])
    assert [s["action"]["automationId"] for s in doc["schedules"]] == seed_ids("y")


def test_ids_in_keeps_only_the_wanted_ids_in_order():
    items = [{"id": "c"}, {"id": "other"}, 7, {"id": "a"}, {"name": "no id"}]
    assert ids_in(items, ["a", "c"]) == ["c", "a"]
    assert ids_in(None, ["a"]) == []
    assert stored_order({"workspaces": items}, "workspaces", ["a"]) == ["a"]
    assert stored_order("not a doc", "workspaces", ["a"]) == []


def test_rendered_order_sorts_by_top_and_drops_hidden_rows():
    assert rendered_order({"a": 40.0, "b": 10.0, "c": None, "d": 25.0}) == [
        "b",
        "d",
        "a",
    ]


def test_the_drop_line_is_read_from_the_class():
    row = "automation-item-x"
    seen = {
        row: {
            "exists": True,
            "attributes": {"class": "connection-tree__item ui-row--reorder-over"},
        }
    }
    assert has_drop_line(seen, row)
    assert not has_drop_line(
        {row: {"exists": True, "attributes": {"class": "ui-row--dragging"}}}, row
    )
    assert not has_drop_line({row: {"exists": False, "attributes": {}}}, row)
    assert not has_drop_line(None, row)


def test_move_matches_the_journey():
    order = move(["1", "2", "3"], "3", 1)
    assert order == ["1", "3", "2"]
    order = move(order, "1", 1)
    assert order == ["3", "1", "2"]
    assert move(order, "2", 0) == ["2", "3", "1"]


def test_the_reorder_chord_uses_cmd_on_macos_only():
    assert reorder_modifiers("darwin") == {"meta": True, "shift": True}
    assert reorder_modifiers("linux") == {"ctrl": True, "shift": True}
    assert reorder_modifiers("win32") == {"ctrl": True, "shift": True}


def test_move_ids_name_each_list_menu_entry():
    assert AUTOMATIONS.move_id("a", "up") == "automation-menu-move-up-a"
    assert WORKSPACES.move_id("w", "down") == "workspace-move-down-w"
    assert SCHEDULES.move_id("s", "up") == "schedule-menu-move-up-s"
    assert SCHEDULES.row_id("s") == "schedule-item-s"


def test_monitor_states_and_favorite_keys_are_read_by_id():
    states = [
        {"config": {"id": "m2"}},
        {"config": {"id": "x"}},
        {"config": "?"},
        {"id": "m1"},
    ]
    assert ids_in(states, ["m1", "m2"]) == ["m2", "m1"]
    keys = ["saved:b", "agent:a1:d1", "saved:a"]
    assert ids_in(keys, ["saved:a", "saved:b"]) == ["saved:b", "saved:a"]
    assert stored_order({"favoritesOrder": keys}, "favoritesOrder", ["saved:a"]) == [
        "saved:a"
    ]


def test_the_monitor_seed_keeps_the_given_order():
    ids = seed_ids("m")
    doc = monitors_doc(ids, 1)
    assert doc["version"] == "1"
    assert stored_order(doc, "monitors", ids) == ids
    assert all(m["url"].startswith("http://127.0.0.1:") for m in doc["monitors"])
    assert len({m["name"] for m in doc["monitors"]}) == 3


def test_the_favorite_seed_stars_the_names_in_reverse_tree_order():
    names = favorite_names("t")
    assert names == ["Zulu t", "Alpha t", "Mike t"]
    doc = with_starred(None, names, 6)
    assert doc["version"] == "6" and doc["agents"] == []
    tree = [c["name"] for c in doc["children"]]
    assert tree == list(reversed(names)), "the tree order must differ from the seed"
    assert all(c["favorite"] is True for c in doc["children"])
    # An existing store keeps its children and agents; the starred ones follow.
    kept = with_starred(
        {"version": "6", "children": [{"name": "x"}], "agents": [1]}, names, 6
    )
    assert kept["children"][0] == {"name": "x"} and kept["agents"] == [1]
    assert len(kept["children"]) == 4


def test_the_new_lists_name_their_rows_and_menu_entries():
    assert MONITORS.row_id("m") == "monitor-row-m"
    assert MONITORS.more_id("m") == "monitor-more-m"
    assert MONITORS.move_id("m", "up") == "monitor-menu-move-up-m"
    key = saved_favorite_key("Zulu t")
    assert FAVORITES.row_id(key) == "favorite-item-saved:Zulu t"
    assert FAVORITES.more_id(key) == "favorite-more-saved:Zulu t"
    assert FAVORITES.move_id(key, "down") == "favorite-move-down-saved:Zulu t"
