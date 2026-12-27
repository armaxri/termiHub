"""The command palette's "Open tabs" and go-to-existing-tab in the real app (#7942).

Feature #7930: the palette lists every open tab of the window, in any panel or
tab group, and choosing one brings its group, panel and tab to the front
without opening a session. A saved connection that already has an open tab
goes to that tab, and ``Alt+Enter`` on it opens a second session; its open tab
is listed once, as that connection's row (#9260). The vitest
suite (``CommandPalette.openTabs.test.tsx``) pins the ranking and the actions
against a seeded store; this suite drives them through real sessions spread
over two panels and two tab groups.
"""

from __future__ import annotations

import sys
from typing import Any, Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    LayoutUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.ui.lookups import iter_tabs

pytestmark = [pytest.mark.integration, pytest.mark.category("tab_management")]

PALETTE_INPUT = "command-palette-input"
SPLIT_H = "terminal-view-split-horizontal"
GROUP_ADD = "tab-group-add"
#: How far ArrowDown may walk the result list to reach a row.
MAX_ROWS = 12


class TestCommandPaletteOpenTabs(
    TerminalUi, TabsUi, LayoutUi, SidebarUi, ConnectionsUi, SystemTest
):
    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        if self.driver.exists(PALETTE_INPUT):
            self.driver.press_key("Escape", PALETTE_INPUT)
        self._close_other_groups()
        self.reset_tabs()

    # ── layout reads across every tab group ──────────────────────────────────
    def _group_roots(self) -> dict[str, Any]:
        """Each tab group's panel tree by group id; the active one read live."""
        groups = self.driver.get_state("tabGroups")
        active = self.driver.get_state("activeTabGroupId")
        roots: dict[str, Any] = {}
        for group in groups if isinstance(groups, list) else []:
            if not isinstance(group, dict) or not group.get("id"):
                continue
            gid = group["id"]
            roots[gid] = self.driver.get_state("rootPanel") if gid == active else group.get("rootPanel")
        return roots

    def _window_tabs(self) -> list[dict[str, Any]]:
        """Every open tab of the window, in every tab group."""
        return [tab for root in self._group_roots().values() for tab in iter_tabs(root)]

    def _sessions_of(self, connection_id: str) -> int:
        return sum(1 for tab in self._window_tabs() if tab.get("connectionId") == connection_id)

    def _place_of(self, tab_id: str) -> Optional[tuple[str, str]]:
        """``(group id, panel id)`` of ``tab_id``, or None."""
        for gid, root in self._group_roots().items():
            panel = self.panel_of_tab(tab_id, root)
            if panel is not None:
                return gid, panel
        return None

    def _settled_tab_id(self, title: str) -> str:
        """The id of the active group's tab titled ``title``, once ids stopped churning."""
        self.tab_id_of(title)
        root = self.settled_root_panel()
        tab = next((t for t in iter_tabs(root) if title in (t.get("title") or "")), None)
        assert tab is not None, f"the {title!r} tab left the active group"
        return tab["id"]

    def _is_focused(self, tab_id: str) -> bool:
        """``tab_id`` is the active tab of the active panel of the active group."""
        place = self._place_of(tab_id)
        if place is None:
            return False
        group, panel = place
        return (
            self.driver.get_state("activeTabGroupId") == group
            and self.driver.get_state("activePanelId") == panel
            and (self.active_tab() or {}).get("id") == tab_id
        )

    def _switch_group(self, group_id: str) -> None:
        self.driver.click(f"tab-group-chip-{group_id}")
        self.wait(
            lambda: self.driver.get_state("activeTabGroupId") == group_id,
            what=f"tab group {group_id} to be active",
        )

    def _close_other_groups(self) -> None:
        """Empty and close every tab group but the first (best effort, for a rerun)."""
        groups = self.driver.get_state("tabGroups")
        ids = [g.get("id") for g in groups if isinstance(g, dict)] if isinstance(groups, list) else []
        for gid in ids[1:]:
            chip = f"tab-group-chip-{gid}"
            if not self.driver.exists(chip):
                continue
            self._switch_group(gid)
            self.close_all_tabs()
            self.driver.press_key("Delete", chip)
            self.wait(lambda c=chip: not self.driver.exists(c), what=f"{chip} to close")
        if not ids:
            return
        first = ids[0]
        # A lone group shows no chips (``TabGroupChips``: only with two or more):
        # it is the active one already.
        if self.driver.exists(f"tab-group-chip-{first}"):
            self._switch_group(first)
        else:
            self.wait(
                lambda: self.driver.get_state("activeTabGroupId") == first,
                what=f"tab group {first} to be the active one",
            )

    # ── the palette ──────────────────────────────────────────────────────────
    def _open_palette(self, query: str) -> None:
        mac = sys.platform == "darwin"
        self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, query)

    def _selected(self, item: str) -> bool:
        return self.driver.get_attribute(item, "aria-selected") == "true"

    def _select_row(self, item: str) -> None:
        """Walk the result list with ArrowDown until ``item`` is the selected row."""
        self.wait(lambda: self.driver.exists(item), what=f"the palette row {item}")
        for _ in range(MAX_ROWS):
            if self._selected(item):
                return
            self.driver.press_key("ArrowDown", PALETTE_INPUT)
        assert self._selected(item), f"ArrowDown never reached the palette row {item}"

    def _press_enter(self, *, alt: bool = False) -> None:
        self.driver.press_key("Enter", PALETTE_INPUT, alt=alt)
        self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")

    # ── the test ─────────────────────────────────────────────────────────────
    def test_open_tabs_go_to_the_tab_and_alt_enter_opens_another(self):
        alpha, beta = unique_name("palette-alpha"), unique_name("palette-beta")

        # Group 1: Alpha in the first panel, Beta in a second panel.
        self.close_all_tabs()
        self.ensure_terminal()
        self.wait(lambda: self.leaf_count() == 1, what="a single panel")
        self.switch_to_connections_sidebar()
        self.create_local_connection(alpha, connect=True)
        alpha_tab = self._settled_tab_id(alpha)
        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="a second panel")
        self.create_local_connection(beta, connect=True)
        beta_tab = self._settled_tab_id(beta)
        alpha_place, beta_place = self._place_of(alpha_tab), self._place_of(beta_tab)
        assert alpha_place and beta_place and alpha_place[1] != beta_place[1], (
            f"Alpha {alpha_place} and Beta {beta_place} must sit in different panels"
        )
        group_one = alpha_place[0]
        alpha_conn = self.require_stable_connection(alpha)["id"]
        beta_conn = self.require_stable_connection(beta)["id"]

        # Group 2, active, with a terminal of its own.
        self.driver.click(GROUP_ADD)
        self.wait(
            lambda: self.driver.get_state("activeTabGroupId") != group_one,
            what="the new tab group to become active",
        )
        group_two = self.settled_active_group_id()
        self.ensure_terminal_in_active_panel()
        sessions = len(self._window_tabs())

        # 1. Find Beta's open tab by its name: the open tab is listed once, as
        #    the saved connection's row that says "Go to open tab" (#9260), and
        #    it is the top row. Enter brings its group, panel and tab to the
        #    front. No new session.
        self._open_palette(beta)
        beta_row = f"command-palette-item-connection:{beta_conn}"
        self.wait(lambda: self._selected(beta_row), what="Beta's open tab as the top row")
        assert "Go to open tab" in self.driver.get_text(beta_row), (
            f"Beta's row does not offer its open tab: {self.driver.get_text(beta_row)!r}"
        )
        assert not self.driver.exists(f"command-palette-item-tab:{beta_tab}"), (
            "Beta's open tab is listed twice: as a tab row and as its connection's row"
        )
        self._press_enter()
        self.wait(lambda: self._is_focused(beta_tab), what="Beta's tab to be focused")
        assert self.driver.get_state("activeTabGroupId") == group_one
        assert len(self._window_tabs()) == sessions, "going to an open tab opened a session"
        self.delay4user(2, reason="the palette went to Beta's tab in group 1")

        # 2. The saved connection Alpha has an open tab: Enter on its connection
        #    row goes to that tab, from the other group, instead of connecting.
        self._switch_group(group_two)
        self._open_palette(alpha)
        alpha_row = f"command-palette-item-connection:{alpha_conn}"
        self._select_row(alpha_row)
        self._press_enter()
        self.wait(lambda: self._is_focused(alpha_tab), what="Alpha's open tab to be focused")
        assert len(self._window_tabs()) == sessions, "the connection row opened a second session"
        assert self._sessions_of(alpha_conn) == 1
        self.delay4user(2, reason="the connection row went to Alpha's open tab")

        # 3. Alt+Enter on the same row opens a second session of Alpha.
        self._open_palette(alpha)
        self._select_row(alpha_row)
        self._press_enter(alt=True)
        self.wait(
            lambda: self._sessions_of(alpha_conn) == 2,
            what="Alt+Enter to open a second Alpha session",
        )
        assert len(self._window_tabs()) == sessions + 1
        self.delay4user(2, reason="Alt+Enter opened another Alpha session")

        self._close_other_groups()
        self.close_all_tabs()
