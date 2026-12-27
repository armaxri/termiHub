"""Tab create / activate / close / rename / color / reorder.

Uses the ``contextMenu`` (Radix context menus), ``pressKey`` (dismiss),
and ``dragTo`` (@dnd-kit reorder) verbs; tab identity/order/color are asserted
from ``rootPanel`` and ``tabColors`` state rather than DOM scraping.

Out of scope for the bridge: the context-menu item Y-coordinate ordering,
which is pixel geometry.
"""

import pytest

from termihub_harness import SystemTest, TabsUi, TerminalUi

pytestmark = pytest.mark.integration

NEW = "terminal-view-new-terminal"


def _leaf_tab_ids(node) -> list:
    """Every tab id in a panel tree, left to right."""
    if not node:
        return []
    if node.get("type") == "leaf":
        return [t.get("id") for t in node.get("tabs", [])]
    return [tid for child in node.get("children", []) for tid in _leaf_tab_ids(child)]


class TestTabManagement(TerminalUi, TabsUi, SystemTest):
    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the tab context menu, the rename or colour
        # dialog, or a close confirm open; each test then closes its tabs from
        # under it (#4834). The shared markers cover the dialogs.
        self.dismiss_modals("tab-context-rename")

    def _reset(self) -> None:
        self.close_all_tabs()
        self.ensure_terminal()

    @pytest.mark.smoke
    def test_new_terminal_adds_an_active_tab(self):
        self._reset()
        before = self.tab_ids()
        self.driver.click(NEW)
        self.wait(lambda: len(self.tab_ids()) == len(before) + 1, what="a new tab")
        added = [t for t in self.tab_ids() if t not in before]
        assert len(added) == 1
        assert self.driver.get_state("rootPanel.activeTabId") == added[0]

    def test_closing_a_tab_removes_it(self):
        self._reset()
        self.driver.click(NEW)
        self.wait(lambda: len(self.tab_ids()) >= 2, what="a second tab")
        target = self.tab_ids()[-1]
        self.close_tab(target)
        self.wait(lambda: target not in self.tab_ids(), what="the tab to close")

    def test_closing_a_live_session_tab_dismisses_confirm_dialog(self):
        # Regression for #1654: a tab holding a live terminal session raises
        # ConfirmSessionCloseDialog on close (``closeLiveSessionConfirm`` defaults
        # to always). ``close_tab`` must dismiss it, otherwise the tab never closes and
        # ``close_all_tabs`` loops re-clicking the X against a stuck dialog.
        self._reset()
        self.driver.click(NEW)
        self.wait(lambda: len(self.tab_ids()) >= 2, what="a second live-session tab")
        target = self.tab_ids()[-1]
        self.close_tab(target)
        self.wait(lambda: target not in self.tab_ids(), what="the live-session tab to close")
        assert not self.driver.exists(
            "confirm-session-close-dialog"
        ), "the live-session confirm dialog must be dismissed, not left blocking the close"

    def test_right_click_opens_the_tab_context_menu(self):
        self._reset()
        tab = self.tab_ids()[0]
        self.driver.context_menu(f"tab-{tab}")
        self.wait(lambda: self.driver.exists("tab-context-rename"), what="the tab context menu")
        assert self.driver.exists("tab-context-output")
        assert self.driver.exists("tab-context-set-color")
        self.driver.press_key("Escape")

    def test_rename_tab_via_context_menu(self):
        self._reset()
        tab = self.tab_ids()[0]
        self.driver.context_menu(f"tab-{tab}")
        self.wait(lambda: self.driver.exists("tab-context-rename"), what="the rename item")
        self.driver.click("tab-context-rename")
        # The tab's title turns into the inline field (#7929), no dialog.
        field = f"tab-rename-input-{tab}"
        self.wait(lambda: self.driver.exists(field), what="the inline rename field")
        assert not self.driver.exists("rename-dialog-input"), "a tab renames inline, not in a dialog"
        self.driver.type(field, "Renamed Tab")
        self.driver.press_key("Enter", field)
        self.wait(lambda: self.find_tab("Renamed Tab") is not None, what="the renamed tab")

    def test_f2_renames_the_focused_tab_and_an_empty_name_restores_it(self):
        self._reset()
        tab = self.tab_ids()[0]
        field = f"tab-rename-input-{tab}"
        original = self._title_of(tab)
        self.driver.press_key("F2", f"tab-{tab}")
        self.wait(lambda: self.driver.exists(field), what="the inline rename field after F2")
        self.driver.type(field, "F2 Renamed")
        self.driver.press_key("Enter", field)
        self.wait(lambda: self._title_of(tab) == "F2 Renamed", what="the renamed tab")
        # Escape leaves the name as it is.
        self.driver.press_key("F2", f"tab-{tab}")
        self.wait(lambda: self.driver.exists(field), what="the inline rename field again")
        self.driver.type(field, "Not kept")
        self.driver.press_key("Escape", field)
        self.wait(lambda: not self.driver.exists(field), what="the field to close on Escape")
        assert self._title_of(tab) == "F2 Renamed", "Escape must not rename the tab"
        # An empty name brings back the tab's automatic title.
        self.driver.press_key("F2", f"tab-{tab}")
        self.wait(lambda: self.driver.exists(field), what="the inline rename field once more")
        self.driver.type(field, "")
        self.driver.press_key("Enter", field)
        self.wait(lambda: self._title_of(tab) == original, what="the automatic title back")

    def _title_of(self, tab_id: str) -> str:
        return next(t.get("title", "") for t in self._all_tabs() if t.get("id") == tab_id)

    def test_set_tab_color_via_context_menu(self):
        self._reset()
        tab = self.tab_ids()[0]
        self.driver.context_menu(f"tab-{tab}")
        self.wait(lambda: self.driver.exists("tab-context-set-color"), what="the set-color item")
        self.driver.click("tab-context-set-color")
        self.wait(lambda: self.driver.exists("color-picker-apply"), what="the color picker")

        if self.driver.exists("color-picker-swatch-ef4444"):
            self.driver.click("color-picker-swatch-ef4444")
        else:
            self.driver.type("color-picker-hex-input", "#ef4444")
        self.driver.click("color-picker-apply")

        self.wait(lambda: self.driver.get_state(f"tabColors.{tab}"), what="the tab color to be set")
        assert "border-left" in (self.driver.get_attribute(f"tab-{tab}", "style") or "")
        self.delay4user(2, reason="tab colored")

    def test_reorder_tabs_by_dragging(self):
        # @dnd-kit reorder: ``drag_to`` wakes the PointerSensor past its activation
        # distance and yields frames so dnd-kit measures droppables and resolves a
        # drop target (#832). Order is asserted from ``rootPanel`` state.
        self._reset()
        self.driver.click(NEW)
        self.driver.click(NEW)
        self.wait(lambda: len(self.tab_ids()) >= 3, what="three tabs")
        order = self.tab_ids()
        self.driver.drag_to(f"tab-{order[-1]}", f"tab-{order[0]}")
        self.wait(lambda: self.tab_ids() != order, what="the tab order to change")
        self.close_all_tabs()

    def _group_tab_ids(self, group_id: str) -> list:
        groups = self.driver.get_state("tabGroups") or []
        group = next((g for g in groups if g.get("id") == group_id), None)
        return _leaf_tab_ids((group or {}).get("rootPanel"))

    def _move_tab_via_group_menu(self, tab: str, item: str) -> None:
        """Right-click ``tab`` and pick ``item`` under "Move to tab group" (#9418).

        With one group the menu has the lone "Move to new tab group" item; with
        more it is a submenu that ends with "New tab group".
        """
        self.driver.context_menu(f"tab-{tab}")
        self.wait(
            lambda: self.driver.exists("tab-context-move-group")
            or self.driver.exists("tab-context-move-group-new"),
            what="the Move to tab group item",
        )
        if self.driver.exists("tab-context-move-group"):
            self.driver.click("tab-context-move-group")
        self.wait(lambda: self.driver.exists(item), what=f"the {item} entry")
        self.driver.click(item)

    def test_move_tab_to_another_tab_group_from_the_menu(self):
        # #9418: a tab moves between tab groups from its menu, without a drag.
        self._reset()
        self.driver.click(NEW)
        self.wait(lambda: len(self.tab_ids()) >= 2, what="a second tab")
        first_group = self.driver.get_state("activeTabGroupId")
        tab = self.tab_ids()[-1]

        self._move_tab_via_group_menu(tab, "tab-context-move-group-new")
        self.wait(
            lambda: self.driver.get_state("activeTabGroupId") != first_group,
            what="the new tab group to be shown",
        )
        new_group = self.driver.get_state("activeTabGroupId")
        assert self._group_tab_ids(new_group) == [tab]
        assert tab not in self._group_tab_ids(first_group)

        self._move_tab_via_group_menu(tab, f"tab-context-move-group-{first_group}")
        self.wait(
            lambda: self.driver.get_state("activeTabGroupId") == first_group,
            what="the first tab group to be shown again",
        )
        assert tab in self._group_tab_ids(first_group)
        assert self.driver.get_state("rootPanel.activeTabId") == tab
