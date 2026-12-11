"""Favorites in the real app: a star survives a restart and a round trip (#7325).

Favorites (#7230) and offline agent favorites (#7237) shipped on mocked unit
tests and the IPC-mock visual lane only (audit 2026-12, T-04). Here the real
app is driven:

* star a connection from its row menu: the Favorites group lists it and
  ``connections.json`` carries ``"favorite": true`` on that connection only;
* restart the app: still starred, in the group and on disk;
* export the connections, import the export under new names: the copy of the
  starred connection is starred, the copy of the other is not;
* unstar from the group: the row and the key on disk are gone;
* a connection starred on a remote agent is listed while the agent is offline,
  from the look kept with the saved agent, and says the agent is not connected.

The app-free tests at the top grade the on-disk readers
(:mod:`termihub_harness.saved_connections`) and the testid helpers, so they run
in the normal lane.
"""

from __future__ import annotations

import json
import socket

import pytest

from termihub_harness import (
    ConnectionsUi,
    FavoritesUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.saved_connections import (
    agent_favorites,
    favorite_key_problems,
    is_starred,
    load_store,
    offline_agent_favorite,
    renamed_export,
    starred_names,
    stored_connection,
    stored_connections,
    stored_setting,
    stored_settings,
    write_store,
)
from termihub_harness.ui.favorites import (
    FAVORITES_GROUP,
    agent_favorite_key,
    favorite_agent_line_testid,
    favorite_connect_testid,
    favorite_item_testid,
    favorite_unstar_testid,
    saved_favorite_key,
)


# ── app-free: the on-disk readers ─────────────────────────────────────────
def _connection(name: str, **extra) -> dict:
    return {
        "type": "connection",
        "name": name,
        "config": {"type": "ssh", "config": {"host": f"{name}.test", "username": "root"}},
        **extra,
    }


def _store() -> dict:
    return {
        "version": "2",
        "children": [
            _connection("top", favorite=True),
            {
                "type": "folder",
                "name": "Work",
                "children": [
                    _connection("web"),
                    {"type": "folder", "name": "Inner", "children": [_connection("db", favorite=True)]},
                ],
            },
        ],
        "agents": [
            {"id": "a1", "name": "Pi", "config": {}, "favoriteConnections": ["d1", "d2"]},
            {"id": "a2", "name": "Lab", "config": {}},
        ],
    }


def test_stored_connections_walk_folders_in_tree_order():
    found = stored_connections(_store())
    assert [(c["name"], c["folderPath"]) for c in found] == [
        ("top", []),
        ("web", ["Work"]),
        ("db", ["Work", "Inner"]),
    ]
    assert stored_connections(None) == [] and stored_connections({"children": "x"}) == []


def test_starred_names_read_the_key_and_its_absence():
    doc = _store()
    assert starred_names(doc) == ["top", "db"]
    assert is_starred(stored_connection(doc, "top"))
    assert not is_starred(stored_connection(doc, "web"))
    assert not is_starred(stored_connection(doc, "missing"))
    assert favorite_key_problems(doc) == []


def test_a_stored_false_star_is_named():
    doc = {"children": [_connection("plain", favorite=False)]}
    problems = favorite_key_problems(doc)
    assert len(problems) == 1 and "'plain'" in problems[0] and "no key" in problems[0]


def test_stored_settings_read_the_inner_config():
    doc = _store()
    assert stored_setting(stored_connection(doc, "web"), "username") == "root"
    assert stored_setting(None, "username") is None
    assert stored_settings(doc, ["top", "nope"], "host") == {"top": "top.test", "nope": None}


def test_agent_favorites_default_to_none_starred():
    assert agent_favorites(_store()) == {"Pi": ["d1", "d2"], "Lab": []}
    assert agent_favorites({}) == {}


def test_renamed_export_renames_connections_only_and_keeps_the_rest():
    doc = _store()
    renamed = renamed_export(doc, "-copy")
    assert [c["name"] for c in stored_connections(renamed)] == ["top-copy", "web-copy", "db-copy"]
    assert starred_names(renamed) == ["top-copy", "db-copy"]
    assert renamed["children"][1]["name"] == "Work"  # folders keep their name
    assert renamed["agents"] == doc["agents"]
    assert [c["name"] for c in stored_connections(doc)] == ["top", "web", "db"]  # not in place
    with pytest.raises(ValueError):
        renamed_export([], "-copy")


def test_offline_agent_favorite_adds_one_agent_with_its_kept_look():
    doc = offline_agent_favorite(
        _store(),
        agent_id="a9",
        agent_name="Offline",
        host="127.0.0.1",
        port=9,
        definition_id="def-1",
        definition_name="Build shell",
    )
    agent = doc["agents"][-1]
    assert agent["favoriteConnections"] == ["def-1"]
    assert agent["favoriteConnectionDetails"]["def-1"] == {
        "name": "Build shell",
        "sessionType": "shell",
    }
    assert agent_favorites(doc)["Offline"] == ["def-1"]
    # Seeding twice replaces the agent instead of adding a second one.
    again = offline_agent_favorite(
        doc, agent_id="a9", agent_name="Offline", host="127.0.0.1", port=9,
        definition_id="def-2", definition_name="Other",
    )
    assert sum(a["id"] == "a9" for a in again["agents"]) == 1


def test_load_and_write_store_round_trip(tmp_path):
    assert load_store(tmp_path) is None  # no file yet
    (tmp_path / "connections.json").write_text("{ not json", encoding="utf-8")
    assert load_store(tmp_path) is None  # half-written
    write_store(tmp_path, _store())
    assert starred_names(load_store(tmp_path)) == ["top", "db"]
    assert not list(tmp_path.glob("*.tmp")), "the temporary file was left behind"


def test_favorite_testids_carry_the_entry_key():
    saved = saved_favorite_key("Prod DB")
    assert saved == "saved:Prod DB"
    assert favorite_item_testid(saved) == "favorite-item-saved:Prod DB"
    assert favorite_unstar_testid(saved) == "favorite-unstar-saved:Prod DB"
    agent = agent_favorite_key("a1", "def-1")
    assert agent == "agent:a1:def-1"
    assert favorite_connect_testid(agent) == "favorite-connect-agent:a1:def-1"
    assert favorite_agent_line_testid(agent) == "favorite-agent-agent:a1:def-1"


# ── the real app ──────────────────────────────────────────────────────────
def closed_port() -> int:
    """A loopback port nothing listens on (bound once, then released)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.mark.integration
class TestFavorites(FavoritesUi, ConnectionsUi, SidebarUi, SettingsUi, SystemTest):
    """One app for the suite; the tests run in order and build on each other."""

    starred = ""
    plain = ""
    IMPORTED = "-imported"
    AGENT_ID = "harness-offline-agent"
    AGENT_NAME = "Offline favorites agent"  # unbound: the name this test gives its agent
    DEFINITION_ID = "harness-def-1"

    def _names(self) -> tuple[str, str]:
        cls = type(self)
        if not cls.starred:
            cls.starred = unique_name("fav-starred")
            cls.plain = unique_name("fav-plain")
            self.switch_to_connections_sidebar()
            self.create_local_connection(cls.starred)
            self.create_local_connection(cls.plain)
            self.require_stable_connection(cls.starred)
            self.require_stable_connection(cls.plain)
        return cls.starred, cls.plain

    @pytest.mark.smoke
    def test_10_a_star_lists_the_connection_and_is_stored(self):
        starred, plain = self._names()
        assert not self.driver.exists(FAVORITES_GROUP), "the group shows with nothing starred"
        self.star_connection(starred)
        assert self.driver.exists(FAVORITES_GROUP)
        assert self.tree_row_starred(starred), "the tree row's star is not filled"
        assert not self.favorite_row_shown(plain)
        doc = load_store(self.config_dir)
        assert starred_names(doc) == [starred], starred_names(doc)
        assert favorite_key_problems(doc) == []

    def test_20_the_star_survives_a_restart(self):
        starred, plain = self._names()
        assert self.starred_on_disk(starred), "test_10 left no star to restart with"
        self.restart_app()
        self.switch_to_connections_sidebar()
        self.wait(lambda: self.favorite_row_shown(starred), what="the favorite after a restart")
        assert not self.favorite_row_shown(plain)
        assert self.find_connection(starred).get("favorite") is True
        assert starred_names(load_store(self.config_dir)) == [starred]

    def test_30_an_export_and_its_import_keep_the_star(self, tmp_path):
        starred, plain = self._names()
        assert self.starred_on_disk(starred), "nothing is starred to export"
        exported = tmp_path / "connections-export.json"
        self.open_import_migration_action("import-migration-json-export-btn")
        self.wait(lambda: self.driver.exists("export-submit"), what="the export dialog")
        self.driver.stub_native_dialog("save", exported)
        self.driver.click("export-submit")
        self.wait(exported.is_file, what="the export to be written")
        self.wait(
            lambda: not self.driver.exists("export-dialog-title"), what="the export dialog to close"
        )
        doc = json.loads(exported.read_text(encoding="utf-8"))
        assert starred_names(doc) == [starred], f"the export stars {starred_names(doc)}"
        assert favorite_key_problems(doc) == []

        renamed = tmp_path / "connections-renamed.json"
        renamed.write_text(json.dumps(renamed_export(doc, self.IMPORTED)), encoding="utf-8")
        self.open_settings_category("import")
        self.driver.stub_native_dialog("open", renamed)
        self.driver.click("import-migration-json-import-btn")
        self.wait(lambda: self.driver.exists("import-dialog-preview"), what="the import preview")
        self.driver.click("import-submit")
        self.wait(lambda: self.driver.exists("import-dialog-success"), what="the import summary")
        self.driver.press_key("Escape")
        self.wait(lambda: not self.driver.exists("import-dialog"), what="the import dialog to close")

        self.switch_to_connections_sidebar()
        copy, plain_copy = f"{starred}{self.IMPORTED}", f"{plain}{self.IMPORTED}"
        self.require_stable_connection(copy)
        self.require_stable_connection(plain_copy)
        self.wait(lambda: self.favorite_row_shown(copy), what="the imported favorite in the group")
        assert not self.favorite_row_shown(plain_copy)
        self.wait(
            lambda: sorted(starred_names(load_store(self.config_dir))) == sorted([starred, copy]),
            what="the imported star on disk",
        )

    def test_40_unstarring_from_the_group_drops_the_row_and_the_key(self):
        starred, _ = self._names()
        for name in starred_names(load_store(self.config_dir)):
            self.unstar_favorite(name)
        self.wait(lambda: not self.driver.exists(FAVORITES_GROUP), what="the empty group to go")
        doc = load_store(self.config_dir)
        assert starred_names(doc) == []
        assert not any("favorite" in c for c in stored_connections(doc)), (
            "an unstarred connection still carries the key"
        )
        assert not self.tree_row_starred(starred)

    def test_50_an_agent_favorite_is_listed_while_its_agent_is_offline(self):
        """#7237: after a restart the agent has not connected; its star still shows."""
        definition = unique_name("fav-agent-shell")
        port = closed_port()

        def seed() -> None:
            doc = load_store(self.config_dir) or {"version": "2", "children": [], "agents": []}
            write_store(
                self.config_dir,
                offline_agent_favorite(
                    doc,
                    agent_id=self.AGENT_ID,
                    agent_name=self.AGENT_NAME,
                    host="127.0.0.1",
                    port=port,
                    definition_id=self.DEFINITION_ID,
                    definition_name=definition,
                ),
            )

        self.restart_app(seed)
        # Remote agents are an experimental feature; the group lists them only then.
        self.enable_experimental_features()
        self.switch_to_connections_sidebar()
        key = agent_favorite_key(self.AGENT_ID, self.DEFINITION_ID)
        self.wait(
            lambda: self.driver.exists(favorite_item_testid(key)),
            what="the offline agent's favorite in the group",
        )
        assert definition in self.driver.get_text(favorite_item_testid(key))
        line = self.driver.get_text(favorite_agent_line_testid(key))
        assert self.AGENT_NAME in line, line
        assert "Not connected" in line, f"the row does not say its agent is offline: {line!r}"
        # Listing it must not connect the agent, and must keep the star stored.
        assert agent_favorites(load_store(self.config_dir))[self.AGENT_NAME] == [
            self.DEFINITION_ID
        ]
