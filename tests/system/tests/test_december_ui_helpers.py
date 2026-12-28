"""Unit tests for the helpers behind the December-feature suites (#7325).

No app: a scripted driver stands in for the file browser, the connection tree
and the Favorites group, so the helper logic of ``test_favorites.py``,
``test_bulk_edit.py``, the Back / Forward tests of ``test_file_browser_local.py``
the "This PC" test of ``test_windows_shells.py`` and the shared delete
confirmation (#7909, #7970) is graded in the normal lane. Those suites themselves need the real app.
"""

from __future__ import annotations

import json

import pytest

from termihub_harness.ui.base import (
    CONFIRM_DELETE_BUTTON,
    CONFIRM_DELETE_DIALOG,
    HarnessMixin,
)
from termihub_harness.ui.bulk_edit import (
    BULK_EDIT_DIALOG,
    BULK_EDIT_SAVE,
    BULK_EDIT_UNDO,
    CTX_BULK_EDIT,
    BulkEditUi,
)
from termihub_harness.ui.favorites import CTX_FAVORITE, FavoritesUi
from termihub_harness.ui.files import (
    FilesUi,
    drive_item_testid,
    drive_letter_of,
    file_row_testid,
    history_chord,
    is_drive_root,
    same_local_folder,
)


class _Harness:
    """The two members every mixin borrows from ``SystemTest``."""

    _MAX_POLLS = 20

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


# ── pure helpers ──────────────────────────────────────────────────────────
def test_history_chord_is_cmd_bracket_on_macos_and_alt_arrow_elsewhere():
    assert history_chord("back", "darwin") == ("[", {"meta": True})
    assert history_chord("forward", "darwin") == ("]", {"meta": True})
    assert history_chord("back", "win32") == ("ArrowLeft", {"alt": True})
    assert history_chord("forward", "linux") == ("ArrowRight", {"alt": True})
    with pytest.raises(ValueError):
        history_chord("up", "linux")


def test_drive_letter_and_root_of_a_displayed_path():
    assert drive_letter_of("C:\\Users\\me") == "C"
    assert drive_letter_of("d:/data") == "D"
    assert drive_letter_of("/home/me") == "" and drive_letter_of("") == ""
    assert is_drive_root("C:\\") and is_drive_root("D:/") and is_drive_root("E:")
    assert not is_drive_root("C:\\Users") and not is_drive_root("/")
    assert drive_item_testid("C") == "file-browser-drive-C:"


# ── Back / Forward and the drive menu ─────────────────────────────────────
class _Browser:
    """A file browser with a path, a history and (optionally) drives."""

    def __init__(self, path, *, drives=()):
        self.path, self.back, self.forward = path, [], []
        self.drives, self.menu_open = list(drives), False
        self.keys: list[tuple] = []

    def go(self, path):
        self.back.append(self.path)
        self.forward.clear()
        self.path = path

    def _step(self, source, sink):
        if source:
            sink.append(self.path)
            self.path = source.pop()

    # Driver surface
    def exists(self, test_id):
        if test_id == "file-browser-drives-menu":
            return self.menu_open
        if test_id.startswith("file-browser-drive-"):
            return self.menu_open and test_id.removeprefix("file-browser-drive-") in self.drives
        return test_id != "file-browser-drives-loading"

    def get_attribute(self, test_id, attribute):
        if test_id == "file-browser-current-path":
            return self.path if attribute == "data-path" else None
        if attribute == "disabled":
            stack = self.back if test_id == "file-browser-back" else self.forward
            return None if stack else ""
        return None

    def click(self, test_id, force=False):
        if test_id == "file-browser-back":
            self._step(self.back, self.forward)
        elif test_id == "file-browser-forward":
            self._step(self.forward, self.back)
        elif test_id == "file-browser-drives":
            self.menu_open = True
        elif test_id.startswith("file-browser-drive-"):
            self.menu_open = False
            self.go(test_id.removeprefix("file-browser-drive-") + "\\")

    def press_key(self, key, test_id=None, **modifiers):
        self.keys.append((key, test_id, modifiers))
        back = key in ("[", "ArrowLeft")
        self._step(self.back if back else self.forward, self.forward if back else self.back)


class _Files(_Harness, FilesUi):
    def __init__(self, browser):
        self.driver = browser

    def wait_for_file_row(self, name, **_):  # the rows are not modelled
        return None


def test_history_steps_follow_the_buttons_and_report_their_ends():
    browser = _Browser("/tmp/ws")
    files = _Files(browser)
    assert not files.history_step_available("back")
    browser.go("/tmp/ws/outer")
    browser.go("/tmp/ws/outer/inner")
    assert files.history_step_available("back") and not files.history_step_available("forward")
    assert files.history_step("back") == "/tmp/ws/outer"
    assert files.history_step("back") == "/tmp/ws"
    assert not files.history_step_available("back")
    assert files.history_step("forward") == "/tmp/ws/outer"


def test_a_history_step_that_is_not_offered_times_out_naming_it():
    with pytest.raises(AssertionError, match="back to be available"):
        _Files(_Browser("/tmp/ws")).history_step("back")


def test_the_history_shortcut_is_sent_to_the_named_row(monkeypatch):
    browser = _Browser("/tmp/ws")
    browser.go("/tmp/ws/outer")
    files = _Files(browser)
    monkeypatch.setattr("termihub_harness.ui.files.sys.platform", "linux")
    assert files.history_step_by_key("back", "inner") == "/tmp/ws"
    assert browser.keys == [("ArrowLeft", file_row_testid("inner"), {"alt": True})]
    monkeypatch.setattr("termihub_harness.ui.files.sys.platform", "darwin")
    assert files.history_step_by_key("forward", "outer") == "/tmp/ws/outer"
    assert browser.keys[-1] == ("]", file_row_testid("outer"), {"meta": True})


def test_the_drive_menu_lists_the_drives_and_a_pick_opens_its_root():
    browser = _Browser("C:\\Users\\runner\\ws", drives=("C:", "D:"))
    files = _Files(browser)
    assert files.open_drive_menu() == ["C", "D"]
    root = files.switch_drive("D")
    assert root == "D:\\" and is_drive_root(root)
    # The switch is a history step: Back returns to the folder that was left.
    assert files.history_step("back") == "C:\\Users\\runner\\ws"


# ── the connection tree: selection, bulk edit, favorites ──────────────────
class _Tree:
    """Saved connections as tree rows, with a keyboard multi-selection."""

    def __init__(self, names, config_dir=None):
        self.rows = [{"id": f"id-{n}", "name": n} for n in names]
        self.selected: list[str] = []
        self.menu: set[str] = set()
        self.dialog = False
        self.toast = False
        self.clicked: list[str] = []
        self.config_dir = config_dir
        self.starred: set[str] = set()

    def _index(self, test_id):
        ids = [f"connection-item-{row['id']}" for row in self.rows]
        return ids.index(test_id) if test_id in ids else -1

    # Driver surface
    def projection_subscribe(self, region):
        return {"subscriptionId": region}

    def projection_state(self, _subscription):
        rows = [{**row, "favorite": row["name"] in self.starred} for row in self.rows]
        return {"cache": {"version": 1, "view": {"connections": rows, "folders": []}}}

    def exists(self, test_id):
        if test_id in self.menu:
            return True
        if test_id == BULK_EDIT_DIALOG:
            return self.dialog
        if test_id == BULK_EDIT_UNDO:
            return self.toast
        if test_id.startswith("favorite-item-saved:") or test_id.startswith("favorite-unstar-saved:"):
            row_id = test_id.split("saved:", 1)[1]
            return any(row["id"] == row_id and row["name"] in self.starred for row in self.rows)
        return self._index(test_id) >= 0

    def get_text(self, test_id):
        assert test_id == CTX_BULK_EDIT
        return f"Edit {len(self.selected)} connections…"

    def click(self, test_id, force=False):
        self.clicked.append(test_id)
        index = self._index(test_id)
        if index >= 0:
            self.selected = [self.rows[index]["name"]]
        elif test_id == CTX_BULK_EDIT:
            self.menu.clear()
            self.dialog = True
        elif test_id == BULK_EDIT_SAVE:
            self.dialog, self.toast = False, True
        elif test_id == BULK_EDIT_UNDO:
            self.toast = False
        elif test_id == CTX_FAVORITE:
            self.menu.clear()
            self._set_star(self.selected[0], self.selected[0] not in self.starred)
        elif test_id.startswith("favorite-unstar-saved:"):
            row_id = test_id.split("saved:", 1)[1]
            self._set_star(next(r["name"] for r in self.rows if r["id"] == row_id), False)

    def press_key(self, key, test_id=None, **modifiers):
        index = self._index(test_id)
        if key == "ArrowDown" and modifiers.get("shift") and 0 <= index < len(self.rows) - 1:
            self.selected.append(self.rows[index + 1]["name"])

    def context_menu(self, test_id):
        index = self._index(test_id)
        name = self.rows[index]["name"]
        if name not in self.selected:
            self.selected = [name]
        self.menu = {CTX_BULK_EDIT} if len(self.selected) > 1 else {CTX_FAVORITE}

    def _set_star(self, name, starred):
        (self.starred.add if starred else self.starred.discard)(name)
        if self.config_dir is not None:
            children = [
                {"type": "connection", "name": r["name"], "config": {"type": "local", "config": {}}}
                | ({"favorite": True} if r["name"] in self.starred else {})
                for r in self.rows
            ]
            (self.config_dir / "connections.json").write_text(
                json.dumps({"version": "2", "children": children, "agents": []}), encoding="utf-8"
            )


class _BulkEdit(_Harness, BulkEditUi):
    def __init__(self, tree):
        self.driver = tree
        self.config_dir = tree.config_dir


def test_a_selection_is_a_click_then_shift_down_onto_each_next_row():
    tree = _Tree(["a", "b", "c", "d"])
    _BulkEdit(tree).select_connections(["a", "b", "c"])
    assert tree.selected == ["a", "b", "c"]


def test_open_bulk_edit_checks_the_menu_counts_the_whole_selection():
    tree = _Tree(["a", "b", "c"])
    ui = _BulkEdit(tree)
    ui.open_bulk_edit(["a", "b", "c"])
    assert tree.dialog
    ui.save_bulk_edit()
    assert not tree.dialog
    ui.undo_bulk_edit()
    assert tree.clicked[-1] == BULK_EDIT_UNDO


def test_open_bulk_edit_names_rows_that_are_not_neighbours():
    # "a" and "c" with "b" between them: Shift+Down from "a" selects "b".
    tree = _Tree(["a", "b", "c", "d"])
    with pytest.raises(AssertionError, match="are the rows neighbours"):
        _BulkEdit(tree).open_bulk_edit(["a", "c", "d", "b"])


class _Favorites(_Harness, FavoritesUi):
    def __init__(self, tree):
        self.driver = tree
        self.config_dir = tree.config_dir

    def connection_context_action(self, name, action_test_id):
        self.driver.selected = [name]
        self.driver.click(action_test_id)


def test_starring_waits_for_the_group_and_for_the_disk(tmp_path):
    tree = _Tree(["prod", "lab"], tmp_path)
    ui = _Favorites(tree)
    assert ui.starred_on_disk("prod") is None  # nothing stored yet
    ui.star_connection("prod")
    assert ui.favorite_row_shown("prod") and not ui.favorite_row_shown("lab")
    assert ui.starred_on_disk("prod") is True and ui.starred_on_disk("lab") is False
    with pytest.raises(AssertionError, match="already a favorite"):
        ui.star_connection("prod")
    ui.unstar_favorite("prod")
    assert not ui.favorite_row_shown("prod") and ui.starred_on_disk("prod") is False


def test_a_star_that_never_reaches_the_disk_fails_the_wait(tmp_path):
    tree = _Tree(["prod"], tmp_path)
    tree._set_star("prod", False)  # the file exists, unstarred
    tree.config_dir = None  # from here on the window changes, the disk does not
    ui = _Favorites(tree)
    ui.config_dir = tmp_path
    with pytest.raises(AssertionError, match="to be stored as starred"):
        ui.star_connection("prod")


# ── The "This PC" test's start folder (#6353) ─────────────────────────────
def test_same_local_folder_ignores_slash_style_case_and_trailing_separators():
    assert same_local_folder("C:\\Users\\runner", "c:/users/runner/")
    assert same_local_folder("C:\\", "C:") and same_local_folder("D:/", "d:\\")
    assert same_local_folder("/home/me/", "/home/me") and same_local_folder("/", "/")
    assert not same_local_folder("/home/Me", "/home/me")  # POSIX paths keep their case
    assert not same_local_folder("C:\\Windows", "C:\\Users\\runner")
    assert not same_local_folder("", "") and not same_local_folder("C:\\", "")


class _LaggingBrowser(_Browser):
    """A browser that still shows ``stale`` for its first ``lag`` path reads.

    The local file browser is one pane for every local tab. After the tab that
    browsed ``stale`` closes and a new shell opens, the bar keeps that folder until
    the new tab's own folder has been resolved and listed (#6353: the cd test's
    ``C:\\Windows`` before the new PowerShell's home). A drive pick likewise lands
    only after the drive root is listed.
    """

    def __init__(self, path, *, stale, lag, drives=()):
        super().__init__(path, drives=drives)
        self.shown, self.lag = stale, lag

    def go(self, path):
        super().go(path)
        self.lag = 2

    def get_attribute(self, test_id, attribute):
        if test_id == "file-browser-current-path" and attribute == "data-path" and self.lag > 0:
            self.lag -= 1
            return self.shown
        self.shown = self.path
        return super().get_attribute(test_id, attribute)


class _App:
    def __init__(self, env):
        self.env = env

    def launch_env(self):
        return dict(self.env)


def test_the_start_folder_is_the_new_shells_home_not_the_closed_tabs_folder(monkeypatch):
    monkeypatch.setattr("termihub_harness.ui.files.sys.platform", "win32")
    browser = _LaggingBrowser(
        "C:\\Users\\runner", stale="C:\\Windows", lag=3, drives=("C:", "D:")
    )
    files = _Files(browser)
    files.app = _App({"USERPROFILE": "C:\\Users\\runner", "HOME": "/c/Users/runner"})
    assert files.shell_home() == "C:\\Users\\runner"
    start = files.wait_for_file_browser_folder(files.shell_home())
    assert start == "C:\\Users\\runner"
    assert files.open_drive_menu() == ["C", "D"]
    # A pick of the drive the browser is already on: the old path has the same
    # letter, so only the root counts as having landed.
    assert files.switch_drive("C") == "C:\\"
    assert files.history_step("back") == start


class _ReportingBrowser(_Browser):
    """A browser on the app's home whose tab reports its folder only later.

    Models nightly 51328200025 (#6353): the browser opens on the home fallback
    (``C:\\Users\\runner``); after ``report_after`` driver calls the backend's
    first folder report for the tab lands (``C:/Users/runner``, the same folder
    spelled differently) and the browser navigates there, undoing a drive
    picked before it.
    """

    def __init__(self, path, *, tab_id, reported, report_after, drives=()):
        super().__init__(path, drives=drives)
        self.tab_id, self.reported, self.calls_left = tab_id, reported, report_after
        self.cwds: dict[str, str] = {}

    def _tick(self):
        if self.calls_left == 0:
            return
        self.calls_left -= 1
        if self.calls_left == 0:
            self.cwds[self.tab_id] = self.reported
            self.go(self.reported)

    def get_state(self, key):
        self._tick()
        return dict(self.cwds) if key == "tabCwds" else None

    def exists(self, test_id):
        self._tick()
        return super().exists(test_id)

    def get_attribute(self, test_id, attribute):
        self._tick()
        return super().get_attribute(test_id, attribute)

    def click(self, test_id, force=False):
        self._tick()
        super().click(test_id, force)


def test_a_drive_pick_waits_for_the_tabs_late_folder_report():
    browser = _ReportingBrowser(
        "C:\\Users\\runner",
        tab_id="tab-1",
        reported="C:/Users/runner",
        report_after=6,
        drives=("C:", "D:"),
    )
    files = _Files(browser)
    # The home is shown before the report: a path check alone passes at once.
    assert files.wait_for_file_browser_folder("C:\\Users\\runner") == "C:\\Users\\runner"
    assert "tab-1" not in browser.cwds
    start = files.wait_for_reported_folder("tab-1")
    assert browser.cwds == {"tab-1": "C:/Users/runner"}
    assert same_local_folder(start, "C:\\Users\\runner")
    files.open_drive_menu()
    # The report already landed, so nothing navigates the pick away again.
    assert files.switch_drive("C") == "C:\\"
    assert browser.path == "C:\\"


def test_a_tab_that_never_reports_its_folder_times_out_naming_it():
    browser = _ReportingBrowser(
        "C:\\Users\\runner", tab_id="tab-1", reported="C:/x", report_after=0
    )
    with pytest.raises(AssertionError, match="tab-9 to report its folder"):
        _Files(browser).wait_for_reported_folder("tab-9")


def test_the_shell_home_is_home_outside_windows(monkeypatch):
    monkeypatch.setattr("termihub_harness.ui.files.sys.platform", "linux")
    files = _Files(_Browser("/home/runner"))
    files.app = _App({"USERPROFILE": "C:\\Users\\x", "HOME": "/home/runner"})
    assert files.shell_home() == "/home/runner"


def test_waiting_for_a_folder_the_browser_never_shows_times_out_naming_it():
    files = _Files(_Browser("C:\\Windows"))
    with pytest.raises(AssertionError, match="Users"):
        files.wait_for_file_browser_folder("C:\\Users\\runner")


def test_a_drive_pick_from_its_root_returns_that_root():
    browser = _LaggingBrowser("D:\\", stale="D:\\", lag=0, drives=("C:", "D:"))
    files = _Files(browser)
    files.open_drive_menu()
    assert files.switch_drive("D") == "D:\\"


# ── the shared delete confirmation (#7909, #7970) ─────────────────────────────
class _DeleteDialog:
    """The dialog shows after ``show_after`` polls and closes when confirmed."""

    def __init__(self, *, show_after: int = 1, closes: bool = True) -> None:
        self.show_after = show_after
        self.closes = closes
        self.polls = 0
        self.open = False
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        self.polls += 1
        if not self.clicks and self.polls >= self.show_after:
            self.open = True
        return test_id in (CONFIRM_DELETE_DIALOG, CONFIRM_DELETE_BUTTON) and self.open

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == CONFIRM_DELETE_BUTTON and self.closes:
            self.open = False


class _Confirm(_Harness, HarnessMixin):
    def __init__(self, dialog: _DeleteDialog) -> None:
        self.driver = dialog


def test_confirm_delete_clicks_delete_and_waits_for_the_dialog_to_close():
    dialog = _DeleteDialog(show_after=3)
    _Confirm(dialog).confirm_delete()
    assert dialog.clicks == [CONFIRM_DELETE_BUTTON]
    assert not dialog.open


def test_confirm_delete_without_a_dialog_times_out_naming_it():
    dialog = _DeleteDialog(show_after=10**9)
    with pytest.raises(AssertionError, match="the delete-monitor confirm dialog"):
        _Confirm(dialog).confirm_delete("the delete-monitor confirm dialog")
    assert dialog.clicks == []


def test_confirm_delete_fails_while_the_dialog_stays_open():
    # A dialog left open covers the next clicks with its overlay (#7970).
    with pytest.raises(AssertionError, match="to close"):
        _Confirm(_DeleteDialog(closes=False)).confirm_delete()
