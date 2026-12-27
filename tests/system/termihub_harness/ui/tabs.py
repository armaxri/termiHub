"""Tab-group helpers (issue #831).

``TabsUi`` walks the panel tree the app exposes via ``getState("rootPanel")`` to
enumerate, find, focus, and close tabs. Suites that assert on tab lifecycle mix
this in alongside :class:`~termihub_harness.SystemTest`.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from .base import HarnessMixin
from .lookups import iter_tabs

#: The "Closed … · Reopen" undo toast (``app/src/utils/reopenTab.ts``).
REOPEN_TOAST = "reopen-tab-toast"

#: A terminal tab's text size rows in its tab menu (#8835,
#: ``app/src/components/Terminal/terminalTabMenuItems.tsx``). Reset shows only
#: while the tab's size differs from the setting.
TAB_TEXT_BIGGER = "tab-context-text-bigger"
TAB_TEXT_SMALLER = "tab-context-text-smaller"
TAB_TEXT_RESET = "tab-context-text-reset"
# The one "Text size ▸" row of the tab menu that holds the three (#8978).
TAB_TEXT_SIZE_MENU = "tab-context-text-size"


class TabsUi(HarnessMixin):
    """Enumerate, find, switch, and close tabs across the active tab group."""

    def _all_tabs(self) -> list[dict[str, Any]]:
        """Every open tab in the active tab group (walks the panel tree)."""
        return iter_tabs(self.driver.get_state("rootPanel"))

    def tab_ids(self) -> list[str]:
        """All tab ids across every panel, in tree order."""
        return [tab["id"] for tab in self._all_tabs() if "id" in tab]

    def tab_count(self) -> int:
        """Number of open tabs across the active tab group's panels."""
        return len(self._all_tabs())

    def find_tab(self, title_substr: str) -> Optional[dict[str, Any]]:
        """Return the first tab whose title contains ``title_substr``, or None."""
        for tab in self._all_tabs():
            if title_substr in (tab.get("title") or ""):
                return tab
        return None

    def tab_id_of(self, title_substr: str) -> str:
        """Wait for the tab whose title contains ``title_substr`` and return its id."""
        tab = self.wait(lambda: self.find_tab(title_substr), what=f"the {title_substr!r} tab")
        return tab["id"]

    def active_tab(self) -> Optional[dict[str, Any]]:
        """The focused tab in the active leaf panel, or None."""
        active_panel_id = self.driver.get_state("activePanelId")

        def find_leaf(node: Any) -> Optional[dict[str, Any]]:
            if not isinstance(node, dict):
                return None
            if node.get("type") == "leaf":
                return node if node.get("id") == active_panel_id else None
            for child in node.get("children") or []:
                found = find_leaf(child)
                if found is not None:
                    return found
            return None

        leaf = find_leaf(self.driver.get_state("rootPanel"))
        if leaf is None:
            return None
        active_tab_id = leaf.get("activeTabId")
        for tab in leaf.get("tabs") or []:
            if tab.get("id") == active_tab_id:
                return tab
        return None

    def open_tab_menu(self, tab_id: str, item: str) -> None:
        """Right-click tab ``tab_id`` and wait for its menu to show ``item``.

        The tab-strip menu is a Radix context menu; it mounts its items only once
        open, so the wait for ``item`` is the wait for the menu.
        """
        self.driver.context_menu(f"tab-{tab_id}")
        self.wait(lambda: self.driver.exists(item), what=f"{item} in the tab menu")

    def pick_tab_menu_item(self, tab_id: str, item: str) -> None:
        """Open tab ``tab_id``'s menu and choose ``item`` from it."""
        self.open_tab_menu(tab_id, item)
        self.driver.click(item)
        self.wait(lambda: not self.driver.exists(item), what="the tab menu to close")

    def switch_to_tab(self, tab_id: str) -> None:
        """Click the tab with the given id to make it active."""
        self.driver.click(f"tab-{tab_id}")

    def switch_to_terminal_tab(self) -> dict[str, Any]:
        """Activate the first open terminal tab and wait for it to focus.

        ``ensure_terminal`` only *creates* a terminal when none exists — when one
        is already open (the fresh app spawns one) it neither switches to it nor
        changes the active tab. Tests that need a terminal tab to become the
        *active* one (so an editor's status-bar items clear) must switch to it
        explicitly; this walks the panel tree for a ``contentType == "terminal"``
        tab, clicks it, and waits until it is the active tab.
        """
        term = next(
            (t for t in self._all_tabs() if t.get("contentType") == "terminal"), None
        )
        assert term is not None, "expected an open terminal tab to switch to"
        self.switch_to_tab(term["id"])
        self.wait(
            lambda: (self.active_tab() or {}).get("id") == term["id"],
            what="the terminal tab to become active",
        )
        return term

    def close_tab(self, tab_id: str) -> None:
        """Close the tab with the given id, confirming any close dialog.

        Up to four dialogs can intercept a close, and they can chain:

        * the keyboard-shortcut confirm (``confirm-close-tab-confirm``);
        * the unsaved-changes dialog a dirty editor/connection/settings tab
          raises (``unsaved-changes-just-close``);
        * the live-session confirm a tab holding a live terminal session raises
          (``confirm-session-close-dialog``, whose confirm button is
          ``ConfirmDialog``'s ``confirm-dialog-confirm``). This is on by default
          — ``settings.closeLiveSessionConfirm`` defaults to ``"always"`` (#1654);
        * the one-time detach notice a tab attached to a persistent agent session
          raises (``confirm-detach-tab-dialog``, confirm button
          ``confirm-detach-tab-confirm``) — on by default via
          ``settings.confirmCloseAttachedTab``.

        Dismissing the unsaved-changes dialog can in turn surface the
        live-session dialog (``finishCloseTab`` runs only after the unsaved gate
        clears), so the live-session dialog is checked last.

        An unsaved-changes prompt that is already open (an Escape cancelled a
        dirty editor, #6277) is answered with discard first: its overlay would
        cover the close button. Discarding is what closing the tab does anyway.

        A live-session or detach confirm already open belongs to an earlier close
        whose dialog arrived after that close's fixed settle (a loaded Windows
        runner, nightly 2026-12-11): it is confirmed first, since its overlay
        would refuse the next close click as covered.
        """
        self._confirm_late_close_dialogs()
        if self.driver.exists("unsaved-changes-just-close"):
            self.driver.click("unsaved-changes-just-close")
            self.wait(
                lambda: not self.driver.exists("unsaved-changes-dialog"),
                what="the open unsaved-changes prompt to close",
            )
            # The prompt was this tab's own when the tab now goes away.
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                if tab_id not in self.tab_ids():
                    return
                time.sleep(0.1)
        self.driver.click(f"tab-close-{tab_id}")
        time.sleep(0.3)
        if self.driver.exists("confirm-close-tab-confirm"):
            self.driver.click("confirm-close-tab-confirm")
        if self.driver.exists("unsaved-changes-just-close"):
            self.driver.click("unsaved-changes-just-close")
            time.sleep(0.3)
        if self.driver.exists("confirm-session-close-dialog"):
            self.driver.click("confirm-dialog-confirm")
        if self.driver.exists("confirm-detach-tab-dialog"):
            self.driver.click("confirm-detach-tab-confirm")

    def _confirm_late_close_dialogs(self) -> None:
        """Confirm a live-session or detach close dialog that is already open."""
        for dialog, confirm in (
            ("confirm-session-close-dialog", "confirm-dialog-confirm"),
            ("confirm-detach-tab-dialog", "confirm-detach-tab-confirm"),
        ):
            if self.driver.exists(dialog):
                self.driver.click(confirm)
                self.wait(
                    lambda d=dialog: not self.driver.exists(d),
                    what=f"the late {dialog} to close",
                )

    def close_all_tabs(self) -> None:
        """Close every open tab (e.g. between reconnect checks).

        The loop is bounded above the current tab count (not a fixed cap) so even
        the 40-terminal performance suite fully drains, while still capping a
        pathological close-that-reopens loop.
        """
        for _ in range(self.tab_count() * 2 + 5):
            tabs = self._all_tabs()
            if not tabs:
                return
            self.close_tab(tabs[0]["id"])
            time.sleep(0.2)

    def reset_tabs(self, *, timeout: float = 30.0) -> None:
        """Close every tab and confirm none remain; raise naming any leftovers.

        The reset a suite with a "starts empty" precondition uses before a
        rerun attempt (see :meth:`SystemTest.reset_before_rerun`, #4829). It
        closes through the UI (the same path as :meth:`close_all_tabs`, so live
        sessions are torn down with their tabs), then waits for the tab count to
        reach zero. If tabs survive, the error lists their ids so a stuck reset
        is diagnosable rather than surfacing later as an ``N == 0`` precondition.

        Shared modals a failed attempt left open (see
        :data:`~termihub_harness.ui.base.COMMON_MODAL_MARKERS`) are dismissed
        first, so a leftover prompt cannot sit over the tab bar (#4834).
        """
        self.dismiss_modals()
        self.close_all_tabs()
        try:
            self.wait(
                lambda: self.tab_count() == 0, timeout=timeout, what="all tabs to close"
            )
        except AssertionError as exc:
            try:
                leftover = self.tab_ids()
            except Exception:  # noqa: BLE001 — diagnostics must not mask the cause
                leftover = ["<unreadable>"]
            raise AssertionError(
                f"tab reset left {len(leftover)} tab(s) open: {leftover} ({exc})"
            ) from exc

    def start_without_tabs(self, *, timeout: float = 15.0) -> None:
        """Close every tab and wait out the "Closed … · Reopen" offer it leaves.

        Closes made while that undo toast is on offer join it (#5828, #5919),
        so a step that grades its own "Closed …" toast must not start with an
        earlier step's tabs still open, nor with their toast still showing: its
        closes would read "Closed 3 tabs · zsh, zsh 2, zsh" (#6691). The toast
        lives 6 s after the last close.
        """
        self.reset_tabs()
        self.wait(
            lambda: not self.driver.exists(REOPEN_TOAST),
            timeout=timeout,
            what="the earlier 'Closed …' toast to time out",
        )

    # ── Terminal text size (#8835) ───────────────────────────────────────────
    def tab_text_size_badge(self, tab_id: str) -> str:
        """The testid of the size badge a terminal tab shows while its size differs."""
        return f"tab-text-size-badge-{tab_id}"

    def tab_text_size_override(self, tab_id: str) -> Optional[int]:
        """The tab's text size override in px (``tabTextSize``), ``None`` when it has none."""
        return (self.driver.get_state("tabTextSize") or {}).get(tab_id)

    def tab_text_size_rows(self, tab_id: str, items: tuple[str, ...]) -> dict[str, bool]:
        """Open the tab's **Text size ▸** submenu and report which of ``items`` are
        enabled (shown and not greyed out); closes the menu again."""
        self._open_text_size_menu(tab_id)

        def enabled(item: str) -> bool:
            return self.driver.exists(item) and (
                self.driver.get_attribute(item, "aria-disabled") != "true"
            )

        shown = {item: enabled(item) for item in items}
        self.driver.close_menus()
        return shown

    def _open_text_size_menu(self, tab_id: str) -> None:
        """Open the tab's menu and its **Text size ▸** submenu (#8978)."""
        self.driver.context_menu(f"tab-{tab_id}")
        self.wait(lambda: self.driver.exists(TAB_TEXT_SIZE_MENU), what="the tab menu")
        self.driver.click(TAB_TEXT_SIZE_MENU)
        self.wait(lambda: self.driver.exists(TAB_TEXT_BIGGER), what="the Text size submenu")

    def increase_tab_text_size(self, tab_id: str) -> None:
        """Pick **Increase terminal text size** from the tab's **Text size ▸** menu."""
        self._open_text_size_menu(tab_id)
        self.driver.click(TAB_TEXT_BIGGER)

    def decrease_tab_text_size(self, tab_id: str) -> None:
        """Pick **Decrease terminal text size** from the tab's **Text size ▸** menu."""
        self._open_text_size_menu(tab_id)
        self.wait(lambda: self.driver.exists(TAB_TEXT_SMALLER), what="the Decrease row")
        self.driver.click(TAB_TEXT_SMALLER)

    def reset_tab_text_size(self, tab_id: str) -> None:
        """Pick **Reset terminal text size** from the tab's **Text size ▸** menu
        (enabled only with an override)."""
        self._open_text_size_menu(tab_id)
        self.wait(lambda: self.driver.exists(TAB_TEXT_RESET), what="the Reset row")
        self.driver.click(TAB_TEXT_RESET)

    def badge_menu_action(self, badge_testid: str) -> None:
        """Pick the one action of a tab badge's menu (#9073).

        A click on a badge (text size, recording, logging, automation) only
        selects its tab and opens the shared ``TabBadgeMenu``; the action
        ("Reset to N px", "Stop recording", …) is its ``<badge>-action`` row.
        """
        action = f"{badge_testid}-action"
        self.driver.click(badge_testid)
        self.wait(lambda: self.driver.exists(action), what=f"the {badge_testid} menu's action")
        self.driver.click(action)

    def reset_text_size_from_badge(self, tab_id: str) -> None:
        """Pick **Reset to N px** from the tab's size badge menu."""
        self.badge_menu_action(f"tab-text-size-badge-{tab_id}")
