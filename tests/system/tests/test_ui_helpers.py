"""Unit tests for the name->element store lookups in termihub_harness.ui.

Machinery group (no app): a stub driver returns canned ``getState`` slices, so
these run anywhere without a build, like the protocol tests.
"""

import pytest

from termihub_harness import find_connection, find_folder
from termihub_harness.bridge import BridgeError
from termihub_harness.ui import (
    active_leaf,
    connection_item_testid,
    find_leaf,
    folder_toggle_testid,
    iter_tabs,
)
from termihub_harness.ui.agent import AgentUi
from termihub_harness.ui.base import HarnessMixin
from termihub_harness.ui.connections import ConnectionsUi
from termihub_harness.ui.settings import SettingsUi
from termihub_harness.ui.tabs import TabsUi
from termihub_harness.ui.windows import WindowsUi


class StubDriver:
    """Minimal Driver stand-in: serves ``get_state(path)`` slices and projection
    region caches.

    ``get_state`` reads the ``state`` dict (used by the panel-tree lookups).
    ``regions`` maps a region id to its projected cache dict, served through the
    ``projection_subscribe``/``projection_state`` pair the connections/folders
    lookups now use — those slices are region-authoritative, so ``get_state`` no
    longer resolves them.
    """

    def __init__(self, state: dict | None = None, *, regions: dict | None = None):
        self._state = state or {}
        self._regions = regions or {}

    def get_state(self, path=None):
        if path is None:
            return self._state
        if path not in self._state:
            raise BridgeError("getState", f'state path "{path}" does not resolve')
        return self._state[path]

    def projection_subscribe(self, region):
        return {"subscriptionId": f"sub-{region}", "region": region}

    def projection_state(self, subscription_id):
        region = subscription_id.removeprefix("sub-")
        # Mirror the real substrate: the recorded cache is the ``{version, view}``
        # ProjectionClient envelope, so the view document is nested under "view".
        return {"cache": {"version": 1, "view": self._regions.get(region, {})}}


class MenuDriver:
    """Driver stub for ``open_named_context_menu``: tracks ``exists``/``context_menu``.

    The sentinel testid only starts to "exist" *after* ``context_menu`` is
    dispatched on the trigger, mirroring the real app: a right-click is what
    mounts the menu (and therefore its sentinel item).
    """

    def __init__(self, *, present, sentinel):
        self._present = set(present)
        self._sentinel = sentinel
        self.context_menu_calls: list[str] = []

    def exists(self, test_id: str) -> bool:
        return test_id in self._present

    def context_menu(self, test_id: str) -> None:
        self.context_menu_calls.append(test_id)
        self._present.add(self._sentinel)


class FakeHarness(HarnessMixin):
    """Concrete ``HarnessMixin`` with an eager ``wait`` for unit tests (no app).

    ``wait`` polls the predicate synchronously up to ``_MAX_POLLS`` times — the
    mutable ``MenuDriver`` / closure state flips truthy within a few polls, so no
    real timing is involved.
    """

    _MAX_POLLS = 50

    def __init__(self, driver):
        self.driver = driver

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


def test_find_connection_matches_by_name():
    # The connections region cache holds both lists (the ConnectionsView twin);
    # find_connection reads its "connections" list.
    driver = StubDriver(
        regions={
            "connections": {
                "connections": [{"id": "a", "name": "prod"}, {"id": "b", "name": "dev"}]
            }
        }
    )
    assert find_connection(driver, "dev") == {"id": "b", "name": "dev"}
    assert find_connection(driver, "missing") is None


def test_find_folder_matches_by_name():
    driver = StubDriver(regions={"connections": {"folders": [{"id": "f1", "name": "work"}]}})
    assert find_folder(driver, "work")["id"] == "f1"
    assert find_folder(driver, "home") is None


def test_lookups_are_resilient_to_unresolved_state():
    # Before any connections exist the region cache is empty; helpers return None
    # rather than raising, so a poll can simply keep waiting.
    driver = StubDriver()
    assert find_connection(driver, "x") is None
    assert find_folder(driver, "x") is None


@pytest.mark.parametrize(
    "builder,value,expected",
    [
        (connection_item_testid, "abc", "connection-item-abc"),
        (folder_toggle_testid, "f1", "folder-toggle-f1"),
    ],
)
def test_testid_builders(builder, value, expected):
    assert builder(value) == expected


def test_open_named_context_menu_dispatches_on_the_resolved_trigger():
    # Item resolves to id "1"; its trigger is mounted, so the menu is dispatched
    # exactly once on that trigger and the helper returns when the sentinel mounts.
    driver = MenuDriver(present={"trigger-1"}, sentinel="ctx-edit")
    harness = FakeHarness(driver)
    harness.open_named_context_menu(
        resolve=lambda: {"id": "1"},
        testid_for=lambda item_id: f"trigger-{item_id}",
        sentinel="ctx-edit",
        what="the menu",
    )
    assert driver.context_menu_calls == ["trigger-1"]


def test_open_named_context_menu_waits_for_resolve_then_a_mounted_trigger():
    # First poll: item unresolved. Then resolved but its trigger not yet in the
    # DOM. Only once both hold is the right-click dispatched — never on a stale id.
    driver = MenuDriver(present=set(), sentinel="ctx-edit")
    harness = FakeHarness(driver)
    poll = 0

    def resolve():
        nonlocal poll
        poll += 1
        if poll == 1:
            return None  # store not loaded yet
        if poll == 2:
            return {"id": "9"}  # resolved, but trigger still unmounted (below)
        driver._present.add("trigger-9")  # trigger mounts from the 3rd poll on
        return {"id": "9"}

    harness.open_named_context_menu(
        resolve=resolve,
        testid_for=lambda item_id: f"trigger-{item_id}",
        sentinel="ctx-edit",
        what="the menu",
    )
    assert driver.context_menu_calls == ["trigger-9"]


class ToolbarDriver:
    """Driver stub for the responsive-toolbar helpers (#4838).

    ``inline`` actions are always mounted; ``in_menu`` actions mount only once the
    overflow trigger has been clicked, like the Radix overflow menu that only
    renders its items while open.
    """

    def __init__(self, *, inline=(), in_menu=(), overflow="tb-overflow"):
        self._inline = set(inline)
        self._in_menu = set(in_menu)
        self._overflow = overflow
        self.menu_open = False
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        if test_id in self._inline:
            return True
        if test_id == self._overflow:
            return bool(self._in_menu)
        return self.menu_open and test_id in self._in_menu

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == self._overflow:
            self.menu_open = not self.menu_open
        elif test_id in self._in_menu:
            self.menu_open = False


def test_invoke_toolbar_action_clicks_an_inline_action_directly():
    driver = ToolbarDriver(inline={"save"}, in_menu={"import"})
    FakeHarness(driver).invoke_toolbar_action("save", overflow="tb-overflow")
    assert driver.clicks == ["save"]


def test_invoke_toolbar_action_opens_the_overflow_menu_when_not_inline():
    # Regression for #4838: Save Current is only in the "…" menu at the default
    # sidebar width, so clicking its testid directly waited forever.
    driver = ToolbarDriver(inline={"new"}, in_menu={"save"})
    FakeHarness(driver).invoke_toolbar_action("save", overflow="tb-overflow")
    assert driver.clicks == ["tb-overflow", "save"]
    assert not driver.menu_open


def test_reveal_toolbar_action_reports_whether_it_opened_the_menu():
    inline = ToolbarDriver(inline={"new"}, in_menu={"save"})
    assert FakeHarness(inline).reveal_toolbar_action("new", overflow="tb-overflow") is False
    assert inline.clicks == []
    collapsed = ToolbarDriver(inline={"new"}, in_menu={"save"})
    assert FakeHarness(collapsed).reveal_toolbar_action("save", overflow="tb-overflow") is True
    assert collapsed.menu_open


def test_invoke_toolbar_action_times_out_when_the_action_is_nowhere():
    driver = ToolbarDriver(inline={"new"}, in_menu={"other"})
    with pytest.raises(AssertionError, match="'save'"):
        FakeHarness(driver).invoke_toolbar_action("save", overflow="tb-overflow")


class FolderCreateDriver:
    """Driver stub for ``create_folder``: the just-created folder's id starts as
    the optimistic ``folder-<timestamp>`` the sidebar assigns, then swaps to its
    persisted path-based id after a couple of region reads.

    This mirrors the backend's optimistic->persisted id swap: the frontend adds a
    folder with ``id: folder-${Date.now()}`` (``ConnectionList.tsx``), the backend
    persists it as a tree and reloads it with a path-based id
    (``compute_folder_id`` == the folder name for a top-level folder), and the
    region cache the harness reads then reflects that settled id. A folder-context
    gesture keyed on the transient optimistic id polls forever for a
    ``folder-toggle-<optimistic>`` element the DOM has already re-rendered under
    the persisted id (#2703).
    """

    def __init__(self, name, optimistic_id, settled_id, *, settle_after=2):
        self._name = name
        self._optimistic = optimistic_id
        self._settled = settled_id
        self._settle_after = settle_after
        self._reads = 0
        self._present = {ConnectionsUi.FOLDER_NAME_INPUT, ConnectionsUi.NEW_CONNECTION_FOLDER}
        self.clicks: list[str] = []
        self.typed: dict[str, str] = {}

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)

    def type(self, test_id: str, value: str) -> None:
        self.typed[test_id] = value

    def exists(self, test_id: str) -> bool:
        return test_id in self._present

    def projection_subscribe(self, region):
        return {"subscriptionId": f"sub-{region}", "region": region}

    def projection_state(self, subscription_id):
        # Serve the optimistic id for the first ``settle_after`` reads, then the
        # persisted one — so a helper that returns on the first match captures the
        # stale optimistic id, while one that waits for the settle gets the real id.
        self._reads += 1
        folder_id = self._optimistic if self._reads <= self._settle_after else self._settled
        view = {"folders": [{"id": folder_id, "name": self._name}]}
        return {"cache": {"version": 1, "view": view}}


class FakeConnectionsHarness(ConnectionsUi):
    """``ConnectionsUi`` with the eager unit-test ``wait`` (no app, no timing)."""

    _MAX_POLLS = 50

    def __init__(self, driver):
        self.driver = driver

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


def test_create_folder_returns_the_settled_persisted_id():
    # Regression for #2703: create_folder must not hand back the transient
    # optimistic ``folder-<ts>`` id, which the backend replaces with a path-based
    # id on the disk round-trip. A folder-context gesture keyed on the optimistic
    # id polls forever for a toggle the DOM re-rendered under the persisted id
    # (the deterministic macOS+Windows nightly failure).
    driver = FolderCreateDriver(
        "edit-folder-42",
        optimistic_id="folder-1788939527346",
        settled_id="edit-folder-42",
    )
    harness = FakeConnectionsHarness(driver)
    folder = harness.create_folder("edit-folder-42")
    assert folder["id"] == "edit-folder-42"
    assert not str(folder["id"]).startswith("folder-")


class FolderInputClosesOnceDriver(FolderCreateDriver):
    """The first "New folder" click opens an input that closes again at once:
    the app, just started, moves the focus and the empty input cancels on blur.
    Only the second click leaves an input open."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, settle_after=0, **kwargs)
        self._present = {ConnectionsUi.NEW_CONNECTION_FOLDER}
        self.folder_clicks = 0

    def click(self, test_id: str) -> None:
        super().click(test_id)
        if test_id == ConnectionsUi.NEW_CONNECTION_FOLDER:
            self.folder_clicks += 1
            if self.folder_clicks >= 2:
                self._present.add(ConnectionsUi.FOLDER_NAME_INPUT)


def test_create_folder_reopens_an_input_that_closed_before_it_was_typed_into():
    driver = FolderInputClosesOnceDriver("moba-target", optimistic_id="f-1", settled_id="moba")
    folder = FakeConnectionsHarness(driver).create_folder("moba-target")
    assert driver.folder_clicks == 2
    assert driver.typed == {ConnectionsUi.FOLDER_NAME_INPUT: "moba-target"}
    assert driver.clicks[-1] == ConnectionsUi.FOLDER_CONFIRM
    assert folder["id"] == "moba"


def test_create_folder_opens_the_input_once_when_it_stays_open():
    driver = FolderCreateDriver("kept", optimistic_id="folder-1", settled_id="kept")
    FakeConnectionsHarness(driver).create_folder("kept")
    assert driver.clicks.count(ConnectionsUi.NEW_CONNECTION_FOLDER) == 1


class NewMenuDriver:
    """Driver stub for ``open_new_connection_editor``: the Saved header's "New ▾" menu.

    Clicking the menu trigger opens the menu; its "New connection" entry exists
    only while the menu is open, and clicking it closes the menu and opens the
    editor a few polls later, as the real tab mounts a render after the click.
    """

    def __init__(self, editor_after: int):
        self.menu_open = False
        self.editor_open = False
        self._editor_in: int | None = None
        self._editor_after = editor_after
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        if self._editor_in is not None:
            self._editor_in -= 1
            if self._editor_in <= 0:
                self.editor_open, self._editor_in = True, None
        if test_id == ConnectionsUi.NEW_CONNECTION_MENU:
            return True
        if test_id == ConnectionsUi.NEW_CONNECTION:
            return self.menu_open
        if test_id in ("connection-editor-name-input", ConnectionsUi.EDITOR_TYPE):
            return self.editor_open
        return False

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == ConnectionsUi.NEW_CONNECTION_MENU:
            self.menu_open = not self.menu_open
        elif test_id == ConnectionsUi.NEW_CONNECTION and self.menu_open:
            self.menu_open = False
            self._editor_in = self._editor_after


def test_open_new_connection_editor_does_not_reopen_the_menu_over_the_editor():
    # #6353: after "New connection" was clicked, the editor mounts a render
    # later. A poll in that gap found the menu closed and the editor not yet
    # open, clicked "New ▾" again, and the editor opened under a re-opened menu
    # that kept the focus: typing the name failed with "does not take the focus".
    driver = NewMenuDriver(editor_after=6)
    FakeConnectionsHarness(driver).open_new_connection_editor()
    assert driver.editor_open
    assert not driver.menu_open, f"menu left open over the editor (clicks: {driver.clicks})"
    assert driver.clicks == [ConnectionsUi.NEW_CONNECTION_MENU, ConnectionsUi.NEW_CONNECTION]


class SaveClosesLaterDriver(NewMenuDriver):
    """A filled editor whose Save closes it a few polls after the click.

    The editor awaits the persisted id before closing its tab (#7101 era), so
    right after the click the saved editor, name field and all, is still there.
    """

    def __init__(self, close_after: int):
        super().__init__(editor_after=2)
        self.editor_open = True
        self._close_in: int | None = None
        self._close_after = close_after

    def exists(self, test_id: str) -> bool:
        if self._close_in is not None:
            self._close_in -= 1
            if self._close_in <= 0:
                self.editor_open, self._close_in = False, None
        if test_id == "connection-editor-save":
            return self.editor_open
        return super().exists(test_id)

    def get_attribute(self, test_id: str, name: str):
        return None

    def click(self, test_id: str) -> None:
        if test_id == "connection-editor-save":
            self.clicks.append(test_id)
            self._close_in = self._close_after
            return
        super().click(test_id)


def test_new_editor_after_save_is_a_fresh_one_not_the_closing_one():
    # Product run 2026-12-09: Save closes the editor only once the connection is
    # persisted, so the next create_* found the saved editor still open, took it
    # for the new one, and typing the name failed when it closed under it.
    driver = SaveClosesLaterDriver(close_after=4)
    harness = FakeConnectionsHarness(driver)
    harness._click_editor_save(False)
    harness.open_new_connection_editor()
    assert driver.editor_open
    assert driver.clicks[-1] == ConnectionsUi.NEW_CONNECTION, driver.clicks


class TabDriver:
    """Driver stub for tab switching: serves ``get_state`` for the panel tree and
    ``activePanelId``, and flips a leaf's ``activeTabId`` when its tab is clicked.

    Clicking ``tab-<id>`` mirrors the real app: the clicked tab becomes the active
    tab of whichever leaf contains it, so ``active_tab()`` then reflects it.
    """

    def __init__(self, root: dict, active_panel_id: str):
        self._root = root
        self._active_panel_id = active_panel_id
        self.clicks: list[str] = []

    def get_state(self, path=None):
        if path == "rootPanel":
            return self._root
        if path == "activePanelId":
            return self._active_panel_id
        raise BridgeError("getState", f'state path "{path}" does not resolve')

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if not test_id.startswith("tab-"):
            return
        tab_id = test_id[len("tab-") :]

        def activate(node):
            if not isinstance(node, dict):
                return
            if node.get("type") == "leaf":
                if any(t.get("id") == tab_id for t in node.get("tabs") or []):
                    node["activeTabId"] = tab_id
                return
            for child in node.get("children") or []:
                activate(child)

        activate(self._root)


class FakeTabs(TabsUi):
    """``TabsUi`` with an eager, app-free ``wait`` (same pattern as FakeHarness)."""

    _MAX_POLLS = 50

    def __init__(self, driver):
        self.driver = driver

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


def test_switch_to_terminal_tab_activates_the_open_terminal():
    # An editor tab is active alongside an open terminal tab. Switching must
    # click the *terminal* tab (by contentType) and leave it the active tab —
    # ``ensure_terminal`` would not have changed the active tab at all.
    root = {
        "type": "leaf",
        "id": "p1",
        "activeTabId": "ed",
        "tabs": [
            {"id": "ed", "contentType": "editor"},
            {"id": "term", "contentType": "terminal"},
        ],
    }
    driver = TabDriver(root, "p1")
    tabs = FakeTabs(driver)
    result = tabs.switch_to_terminal_tab()
    assert result["id"] == "term"
    assert driver.clicks == ["tab-term"]
    assert tabs.active_tab()["id"] == "term"


def test_switch_to_terminal_tab_raises_when_no_terminal_is_open():
    root = {
        "type": "leaf",
        "id": "p1",
        "activeTabId": "ed",
        "tabs": [{"id": "ed", "contentType": "editor"}],
    }
    tabs = FakeTabs(TabDriver(root, "p1"))
    with pytest.raises(AssertionError):
        tabs.switch_to_terminal_tab()


def test_iter_tabs_flattens_a_split_tree_in_order():
    # A horizontal split of two leaves, each with its own tabs.
    root = {
        "type": "split",
        "children": [
            {"type": "leaf", "id": "p1", "tabs": [{"id": "a"}, {"id": "b"}]},
            {"type": "leaf", "id": "p2", "tabs": [{"id": "c"}]},
        ],
    }
    assert [tab["id"] for tab in iter_tabs(root)] == ["a", "b", "c"]


def test_iter_tabs_handles_a_single_leaf_and_empty_or_malformed_nodes():
    one_leaf = {"type": "leaf", "id": "p1", "tabs": [{"id": "x"}]}
    assert [tab["id"] for tab in iter_tabs(one_leaf)] == ["x"]
    # A partially-built tree (mid-restart) yields whatever it has, never raises.
    assert iter_tabs({"type": "leaf", "id": "p1"}) == []
    assert iter_tabs({"type": "leaf", "id": "p1", "tabs": []}) == []
    assert iter_tabs(None) == []
    assert iter_tabs({"type": "split", "children": [None, "junk"]}) == []


_SPLIT_TREE = {
    "type": "split",
    "children": [
        {"type": "leaf", "id": "p1", "tabs": [{"id": "a"}]},
        {"type": "leaf", "id": "p2", "tabs": []},
    ],
}


def test_find_leaf_locates_a_leaf_by_id_or_returns_none():
    assert find_leaf(_SPLIT_TREE, "p1")["tabs"] == [{"id": "a"}]
    assert find_leaf(_SPLIT_TREE, "p2")["tabs"] == []
    assert find_leaf(_SPLIT_TREE, "missing") is None
    # Malformed / partial nodes never raise.
    assert find_leaf(None, "p1") is None
    assert find_leaf({"type": "split", "children": [None, "junk"]}, "p1") is None


def test_active_leaf_returns_the_active_panels_leaf():
    # The freshly-split active panel (#1656) is empty while the other holds a tab.
    driver = StubDriver({"activePanelId": "p2", "rootPanel": _SPLIT_TREE})
    assert active_leaf(driver) == {"type": "leaf", "id": "p2", "tabs": []}


def test_active_leaf_is_none_when_unresolved():
    # No active panel, or a tree that hasn't loaded yet (BridgeError) → None.
    assert active_leaf(StubDriver({"activePanelId": None, "rootPanel": _SPLIT_TREE})) is None
    assert active_leaf(StubDriver({"rootPanel": _SPLIT_TREE})) is None
    assert active_leaf(StubDriver({"activePanelId": "p1"})) is None


class SettingsMountDriver:
    """Driver stub for ``open_settings_tab``: the Settings panel mounts a few
    polls *after* the gear-menu click, like the real app on a slow runner."""

    def __init__(self, mount_after: int):
        self.mount_after = mount_after
        self.menu_open = False
        self.polls_since_open = None
        self.clicks: list[str] = []
        #: Nav items inside a folded group (#5561); the group toggle unfolds them.
        self.folded: set[str] = set()

    @property
    def mounted(self) -> bool:
        return self.polls_since_open is not None and self.polls_since_open >= self.mount_after

    def click(self, test_id: str) -> None:
        if test_id.startswith("settings-nav-") and not self.mounted:
            raise BridgeError("click", f'no element with data-testid="{test_id}"')
        self.clicks.append(test_id)
        if test_id == "activity-bar-settings":
            self.menu_open = True
        elif test_id == "settings-menu-open":
            self.polls_since_open = 0
        elif test_id == "settings-navgroup-advanced-toggle":
            self.folded.clear()

    def get_attribute(self, test_id: str, attribute: str):
        if test_id.startswith("settings-nav-") and test_id in self.folded:
            return {"data-group-collapsed": "true", "data-nav-group": "advanced"}.get(attribute)
        return None

    def exists(self, test_id: str) -> bool:
        if test_id == "settings-menu-open":
            return self.menu_open
        if test_id.startswith("settings-nav-"):
            if self.polls_since_open is not None:
                self.polls_since_open += 1
            return self.mounted
        return False


class FakeSettings(SettingsUi, FakeHarness):
    pass


def test_open_settings_tab_returns_only_once_the_panel_mounted():
    # #5167: it used to return right after the menu click, so the
    # caller's settings-nav click raced the mount on every OS.
    driver = SettingsMountDriver(mount_after=3)
    FakeSettings(driver).open_settings_tab()
    assert driver.mounted
    assert driver.clicks == ["activity-bar-settings", "settings-menu-open"]


def test_open_settings_category_clicks_the_nav_after_the_mount():
    driver = SettingsMountDriver(mount_after=5)
    FakeSettings(driver).open_settings_category("appearance")
    assert driver.clicks[-1] == "settings-nav-appearance"


def test_open_settings_category_opens_a_folded_nav_group_first():
    # #5561: rare categories (Portable mode, X server, ...) sit in the folded
    # Advanced group; the helper opens it the way a user would, then clicks.
    driver = SettingsMountDriver(mount_after=1)
    driver.folded.add("settings-nav-portable")
    FakeSettings(driver).open_settings_category("portable")
    assert driver.clicks[-2:] == ["settings-navgroup-advanced-toggle", "settings-nav-portable"]


def test_open_settings_category_skips_the_toggle_for_a_visible_item():
    driver = SettingsMountDriver(mount_after=1)
    FakeSettings(driver).open_settings_category("general")
    assert "settings-navgroup-advanced-toggle" not in driver.clicks


def test_open_settings_tab_times_out_when_the_panel_never_mounts():
    driver = SettingsMountDriver(mount_after=10_000)
    with pytest.raises(AssertionError, match="the settings panel to mount"):
        FakeSettings(driver).open_settings_tab()


class FakeAgentHarness(AgentUi):
    """``AgentUi`` over a config dir and a scripted agents region (no app)."""

    _MAX_POLLS = 50

    def __init__(self, config_dir, region):
        self.driver = None
        self._config_dir = config_dir
        self._region = region

    @property
    def config_dir(self):
        return self._config_dir

    def remote_agents(self):
        return self._region()

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


def test_set_agent_path_edits_the_saved_agent_and_waits_for_the_region(tmp_path):
    """#5511: ``agentPath`` lands in the saved agent's config, nothing else
    changes, and the call returns once the region carries it (the app's
    file watcher reloads it there)."""
    import json

    store = tmp_path / "connections.json"
    doc = {
        "version": "2",
        "children": [{"type": "connection", "id": "c1"}],
        "agents": [
            {"id": "other", "name": "o", "config": {"host": "h"}},
            {"id": "a1", "name": "n", "config": {"host": "h", "port": 22}},
        ],
        "futureField": 1,
    }
    store.write_text(json.dumps(doc), encoding="utf-8")
    path = "C:/Users/u/AppData/Local/termiHub/agent/termihub-agent.exe"

    def region():
        saved = json.loads(store.read_text(encoding="utf-8"))
        return saved["agents"]

    agent = FakeAgentHarness(tmp_path, region).set_agent_path("a1", path)

    assert agent["config"] == {"host": "h", "port": 22, "agentPath": path}
    saved = json.loads(store.read_text(encoding="utf-8"))
    doc["agents"][1]["config"]["agentPath"] = path
    assert saved == doc
    assert sorted(p.name for p in tmp_path.iterdir()) == ["connections.json"]


def test_set_agent_path_waits_for_the_agent_to_be_saved(tmp_path):
    store = tmp_path / "connections.json"
    store.write_text('{"version": "2", "children": [], "agents": []}', encoding="utf-8")
    harness = FakeAgentHarness(tmp_path, lambda: [])
    with pytest.raises(AssertionError, match="to be saved"):
        harness.set_agent_path("a1", "C:/x/termihub-agent.exe")


class SubmenuDriver:
    """Driver stub for the move-to-window submenus (#9627).

    Clicking the gear opens its menu; clicking the "Move all tabs to window"
    trigger opens the submenu, except that the first open is closed again at
    once, as a terminal that finished mounting in a fresh window took the focus.
    """

    TRIGGER = "settings-menu-move-all-tabs"

    def __init__(self, *, closes_first_open: bool):
        self._present = {"activity-bar-settings"}
        self._closes_first_open = closes_first_open
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        return test_id in self._present

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == "activity-bar-settings":
            self._present.add(self.TRIGGER)
        elif test_id == self.TRIGGER:
            if self._closes_first_open:
                self._closes_first_open = False
                return
            self._present |= {f"{self.TRIGGER}-submenu", f"{self.TRIGGER}-main"}
        elif test_id == f"{self.TRIGGER}-main":
            self._present = {"activity-bar-settings"}


class FakeWindows(WindowsUi):
    """``WindowsUi`` with an eager, app-free ``wait`` (same pattern as FakeHarness)."""

    _MAX_POLLS = 50

    def __init__(self, driver):
        self.driver = driver

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        for _ in range(self._MAX_POLLS):
            result = predicate()
            if result:
                return result
        raise AssertionError(f"timed out waiting for {what}")


@pytest.mark.parametrize("closes_first_open", [False, True])
def test_move_all_tabs_via_gear_reopens_a_submenu_that_closed(closes_first_open):
    driver = SubmenuDriver(closes_first_open=closes_first_open)
    FakeWindows(driver).move_all_tabs_via_gear(driver, "main")
    trigger_clicks = driver.clicks.count(SubmenuDriver.TRIGGER)
    assert trigger_clicks == (2 if closes_first_open else 1)
    assert driver.clicks[-1] == f"{SubmenuDriver.TRIGGER}-main"


class PaletteDriver:
    """The command palette's Escape rules (#9684, #8733), with no app.

    Escape on a field with text clears it and keeps the palette open; on the
    empty field it goes back from a sub-picker to the root list, or closes the
    palette from the root list.
    """

    INPUT = "command-palette-input"

    def __init__(self, *, query: str = "", in_picker: bool = False, open_: bool = True):
        self.query = query
        self.in_picker = in_picker
        self.open = open_
        self.escapes = 0

    def exists(self, test_id):
        return self.open and test_id == self.INPUT

    def get_value(self, test_id):
        if not self.exists(test_id):
            raise BridgeError(f"no element {test_id}")
        return self.query

    def press_key(self, key, test_id=None, **_mods):
        assert (key, test_id) == ("Escape", self.INPUT)
        assert self.open, "Escape pressed on a closed palette"
        self.escapes += 1
        if self.query:
            self.query = ""
        elif self.in_picker:
            self.in_picker = False
        else:
            self.open = False


@pytest.mark.parametrize(
    ("query", "in_picker", "escapes"),
    [("", False, 1), ("Revert to saved", False, 2), ("ssh", True, 3)],
)
def test_close_command_palette_presses_escape_until_it_is_gone(query, in_picker, escapes):
    driver = PaletteDriver(query=query, in_picker=in_picker)
    FakeHarness(driver).close_command_palette()
    assert not driver.open
    assert driver.escapes == escapes


def test_close_command_palette_is_a_no_op_while_it_is_closed():
    driver = PaletteDriver(open_=False)
    FakeHarness(driver).close_command_palette()
    assert driver.escapes == 0
