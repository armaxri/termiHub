"""Bulk edit in the real app: what it writes, and what Undo writes back (#7325).

"Edit N connections…" (#7231) rewrites a field of many saved connections at
once, and Undo is the only way back. It shipped on two unit suites that each
mock the other half (audit 2026-12, T-04). Here the real app is driven and the
result is graded on ``connections.json``:

* select three SSH connections and a local shell, change the username: the
  three SSH connections are stored with the new username, every other stored
  setting of theirs is unchanged, and the local shell is untouched and named
  as skipped;
* Undo: the three usernames are stored as they were, byte for byte with the
  store before the edit;
* the change survives a restart when it is not undone.

The app-free tests at the top grade the helpers and the store comparison, so
they run in the normal lane.
"""

from __future__ import annotations

import copy

import pytest

from termihub_harness import (
    BulkEditUi,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.saved_connections import (
    load_store,
    stored_connection,
    stored_connections,
    stored_settings,
)
from termihub_harness.ui.bulk_edit import (
    BULK_EDIT_SKIP_NOTE,
    BULK_EDIT_UNDO_TOAST,
    BULK_EDIT_USERNAME,
    bulk_edit_menu_count,
)


def changed_settings(before: object, after: object) -> dict[str, list[str]]:
    """Connection name -> the stored keys that differ between two store documents.

    Top-level node keys are named as they are; a key of the connection's own
    config is named ``config.<key>``. A connection present in only one of the
    two documents reads ``["<added>"]`` or ``["<removed>"]``.
    """
    old = {c["name"]: c for c in stored_connections(before)}
    new = {c["name"]: c for c in stored_connections(after)}
    changed: dict[str, list[str]] = {}
    for name in sorted(old.keys() | new.keys()):
        if name not in new:
            changed[name] = ["<removed>"]
        elif name not in old:
            changed[name] = ["<added>"]
        else:
            keys = _node_diff(old[name], new[name])
            if keys:
                changed[name] = keys
    return changed


def _node_diff(old: dict, new: dict) -> list[str]:
    keys = sorted(k for k in old.keys() | new.keys() if k != "config" and old.get(k) != new.get(k))
    old_inner = (old.get("config") or {}).get("config") or {}
    new_inner = (new.get("config") or {}).get("config") or {}
    if (old.get("config") or {}).get("type") != (new.get("config") or {}).get("type"):
        keys.append("config.type")
    keys += sorted(
        f"config.{k}" for k in old_inner.keys() | new_inner.keys() if old_inner.get(k) != new_inner.get(k)
    )
    return keys


# ── app-free ──────────────────────────────────────────────────────────────
def _ssh(name: str, username: str, **extra) -> dict:
    return {
        "type": "connection",
        "name": name,
        "config": {"type": "ssh", "config": {"host": "h", "port": 22, "username": username}},
        **extra,
    }


def _store() -> dict:
    return {
        "version": "2",
        "children": [
            {"type": "folder", "name": "F", "children": [_ssh("a", "root"), _ssh("b", "deploy")]},
            {"type": "connection", "name": "sh", "config": {"type": "local", "config": {}}},
        ],
    }


def test_menu_count_reads_the_number_of_selected_connections():
    assert bulk_edit_menu_count("Edit 3 connections…") == 3
    assert bulk_edit_menu_count("Edit 12 connections…") == 12
    assert bulk_edit_menu_count("Edit") == 0
    assert bulk_edit_menu_count("") == 0


def test_an_unchanged_store_has_no_changed_settings():
    assert changed_settings(_store(), copy.deepcopy(_store())) == {}


def test_a_bulk_username_edit_shows_as_exactly_that_field():
    after = _store()
    for node in after["children"][0]["children"]:
        node["config"]["config"]["username"] = "ops"
    assert changed_settings(_store(), after) == {
        "a": ["config.username"],
        "b": ["config.username"],
    }
    assert stored_settings(after, ["a", "b", "sh"], "username") == {
        "a": "ops",
        "b": "ops",
        "sh": None,
    }


def test_a_collateral_change_is_named():
    after = _store()
    after["children"][0]["children"][0]["config"]["config"]["port"] = 2222
    after["children"][0]["children"][1]["iconColor"] = "red"
    after["children"][1]["config"]["type"] = "ssh"
    assert changed_settings(_store(), after) == {
        "a": ["config.port"],
        "b": ["iconColor"],
        "sh": ["config.type"],
    }


def test_added_and_removed_connections_are_named():
    after = _store()
    after["children"].pop()
    after["children"].append(_ssh("new", "x"))
    assert changed_settings(_store(), after) == {"new": ["<added>"], "sh": ["<removed>"]}


# ── the real app ──────────────────────────────────────────────────────────
@pytest.mark.integration
class TestBulkEdit(BulkEditUi, ConnectionsUi, SidebarUi, SystemTest):
    """One app for the suite; the tests run in order and build on each other."""

    names: tuple[str, ...] = ()
    shell = ""
    #: The usernames the three SSH connections are created with.
    BEFORE = ("root", "deploy", "admin")
    NEW_USERNAME = "ops"

    def _connections(self) -> tuple[tuple[str, ...], str]:
        """Three SSH connections and a local shell, created once, as tree neighbours."""
        cls = type(self)
        if not cls.names:
            self.switch_to_connections_sidebar()
            names = tuple(unique_name(f"bulk-ssh-{i}") for i in range(3))
            for name, username in zip(names, self.BEFORE):
                # Never connected: nothing listens for it, and nothing needs to.
                self.create_ssh_connection(name, host="127.0.0.1", port=22, username=username)
                self.require_stable_connection(name)
            shell = unique_name("bulk-shell")
            self.create_local_connection(shell)
            self.require_stable_connection(shell)
            cls.names, cls.shell = names, shell
        return cls.names, cls.shell

    def _before(self) -> dict[str, str]:
        names, _ = self._connections()
        return dict(zip(names, self.BEFORE))

    def _toast_text(self) -> str:
        self.wait(lambda: self.driver.exists(BULK_EDIT_UNDO_TOAST), what="the bulk edit toast")
        return self.driver.get_text(BULK_EDIT_UNDO_TOAST)

    def _edit_username(self) -> tuple[dict, dict]:
        """Bulk-edit the username of all four; return the store before and after."""
        names, shell = self._connections()
        self.wait_usernames_on_disk(self._before(), what="the connections as created")
        before = load_store(self.config_dir)
        self.open_bulk_edit([*names, shell])
        note = self.driver.get_text(BULK_EDIT_SKIP_NOTE)
        assert shell in note, f"the dialog does not name the skipped connection: {note!r}"
        self.driver.type(BULK_EDIT_USERNAME, self.NEW_USERNAME)
        self.save_bulk_edit()
        self.wait_usernames_on_disk(
            dict.fromkeys(names, self.NEW_USERNAME), what="the new username on disk"
        )
        return before, load_store(self.config_dir)

    @pytest.mark.smoke
    def test_10_bulk_edit_stores_only_the_changed_field(self):
        names, shell = self._connections()
        before, after = self._edit_username()
        assert changed_settings(before, after) == dict.fromkeys(names, ["config.username"])
        assert stored_connection(after, shell) == stored_connection(before, shell)
        toast = self._toast_text()
        assert "3" in toast and shell in toast, (
            f"the toast does not count the 3 changed or name the skipped one: {toast!r}"
        )
        # The tree shows what is stored.
        for name in names:
            assert self.find_connection(name)["config"]["config"]["username"] == self.NEW_USERNAME

    def test_20_undo_stores_the_usernames_as_they_were(self):
        names, _ = self._connections()
        if self.usernames_on_disk(names) != dict.fromkeys(names, self.NEW_USERNAME):
            self._edit_username()  # a rerun, or test_10 did not get this far
        self._toast_text()
        self.undo_bulk_edit()
        self.wait_usernames_on_disk(self._before(), what="Undo to store the old usernames")
        for name, username in self._before().items():
            assert self.find_connection(name)["config"]["config"]["username"] == username

    def test_30_undo_leaves_the_store_as_before_the_edit(self):
        before, after = self._edit_username()
        assert changed_settings(before, after), "the edit stored nothing"
        self._toast_text()
        self.undo_bulk_edit()
        self.wait_usernames_on_disk(self._before(), what="Undo to store the old usernames")
        assert changed_settings(before, load_store(self.config_dir)) == {}

    def test_40_a_bulk_edit_that_is_not_undone_survives_a_restart(self):
        names, shell = self._connections()
        _, after = self._edit_username()
        self.restart_app()
        self.switch_to_connections_sidebar()
        for name in names:
            self.wait(
                lambda n=name: (self.find_connection(n) or {})
                .get("config", {})
                .get("config", {})
                .get("username")
                == self.NEW_USERNAME,
                what=f"{name} with the new username after a restart",
            )
        assert changed_settings(after, load_store(self.config_dir)) == {}
        assert self.find_connection(shell) is not None
