"""Multi-window helpers (#3720).

``WindowsUi`` drives the app's native-window journeys through the multi-window
bridge: open a new window (the real "New Window" shortcut, #1902), move a live
tab into another window (the tab context menu, #1900/#1901), move a whole tab
group (the group chip's menu, #8685/#8697) or every tab of a window (the gear
menu and the command palette, #8698), read a window's tabs and tab groups, and
resolve its close-with-live-tabs decision dialog (#1903).

Every window is its own page with its own store and bridge socket, so each has
its own :class:`~termihub_harness.bridge.Driver` — reach one with
``self.driver.window(label)``. The helpers here take the target window's driver
explicitly; ``self.driver`` stays the main window, as in every other suite.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Optional

from ..bridge import BridgeError, Driver
from .base import HarnessMixin
from .lookups import iter_tabs

#: A stable, non-editable control to focus before pressing a global shortcut, so
#: the keystroke is handled by the app's shortcut layer rather than swallowed by
#: a focused terminal's xterm input.
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"

#: The close-with-live-tabs decision dialog and its controls (#1903).
CLOSE_DIALOG = "close-window-decision-dialog"
CLOSE_DIALOG_MOVE = "close-window-decision-move"
CLOSE_DIALOG_END = "close-window-decision-end"
CLOSE_DIALOG_CANCEL = "close-window-decision-cancel"
CLOSE_DIALOG_TERMINATE_ROW = "close-loss-outcome-terminate"
#: A row's outcome under the default Move tabs: the rows follow the focused
#: button (#6474), so this shows until the destructive button is focused.
CLOSE_DIALOG_MOVE_ROW = "close-loss-outcome-move"
#: A quit with several windows that would lose something is one dialog in the
#: window that leads it (#9150): one group per window (``data-window`` holds
#: its label), each under a heading ("Main window (this window)", "Window 2").
QUIT_DIALOG_WINDOW_GROUP = "close-window-decision-window"
QUIT_DIALOG_WINDOW_HEADING = "close-loss-heading"
#: The list of those groups; its text names every window the quit would cost something.
QUIT_DIALOG_WINDOWS = "close-window-decision-windows"

#: The group chip menu's "Move group to window ▸" trigger (#8685). Its rows are
#: ``tab-group-ctx-move-window-new`` and ``tab-group-ctx-move-window-<label>``.
GROUP_MOVE_WINDOW = "tab-group-ctx-move-window"
#: The gear menu's "Move all tabs to window ▸" trigger (#8698). Its rows are
#: ``settings-menu-move-all-tabs-new`` and ``settings-menu-move-all-tabs-<label>``.
GEAR_MOVE_ALL_TABS = "settings-menu-move-all-tabs"
#: The gear menu's "Quit termiHub" item, Windows and Linux only (#7187).
GEAR_QUIT = "settings-menu-quit"
#: The command palette's search field and its "Move all tabs to window…"
#: command, which opens a sub-picker of the windows (#8698).
PALETTE_INPUT = "command-palette-input"
PALETTE_MOVE_ALL_TABS = "command-palette-item-command:move-all-tabs-to-window"


def window_tabs(driver: Driver) -> list[dict[str, Any]]:
    """Every tab in ``driver``'s window (its active tab group's panel tree)."""
    return iter_tabs(driver.get_state("rootPanel"))


def find_tab_by_session(driver: Driver, session_id: str) -> Optional[dict[str, Any]]:
    """The tab in ``driver``'s window bound to backend session ``session_id``."""
    return next((t for t in window_tabs(driver) if t.get("sessionId") == session_id), None)


def window_groups(driver: Driver) -> list[dict[str, Any]]:
    """Every tab group of ``driver``'s window, each with its current panel tree.

    The shown group's tree is read live from ``rootPanel``: the copy kept in
    ``tabGroups`` can lag behind it.
    """
    groups = driver.get_state("tabGroups")
    active = driver.get_state("activeTabGroupId")
    out: list[dict[str, Any]] = []
    for group in groups if isinstance(groups, list) else []:
        if not isinstance(group, dict) or not group.get("id"):
            continue
        root = driver.get_state("rootPanel") if group["id"] == active else group.get("rootPanel")
        out.append({**group, "rootPanel": root})
    return out


def all_window_tabs(driver: Driver) -> list[dict[str, Any]]:
    """Every tab in ``driver``'s window, in every tab group."""
    return [tab for group in window_groups(driver) for tab in iter_tabs(group["rootPanel"])]


def find_window_tab_by_session(driver: Driver, session_id: str) -> Optional[dict[str, Any]]:
    """The tab bound to ``session_id`` in any tab group of ``driver``'s window."""
    return next((t for t in all_window_tabs(driver) if t.get("sessionId") == session_id), None)


def panel_sessions(node: Any) -> list[list[str]]:
    """The backend session ids of each leaf panel under ``node``, in tree order.

    A tab moved to another window gets a new tab id there but keeps its
    session, so the sessions tell whether a split arrived with the same tabs in
    the same panels.
    """
    if not isinstance(node, dict):
        return []
    if node.get("type") == "leaf":
        tabs = node.get("tabs") or []
        return [[t["sessionId"] for t in tabs if isinstance(t, dict) and t.get("sessionId")]]
    return [leaf for child in node.get("children") or [] for leaf in panel_sessions(child)]


def last_session_windows(config_dir: Path) -> list[str]:
    """Window ids recorded in the persisted ``last-session.json`` (#1925).

    Empty when the file is absent/unreadable or the session is single-window
    (a legacy save carries no ``windows`` set).
    """
    try:
        data = json.loads((config_dir / "last-session.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    windows = data.get("windows") if isinstance(data, dict) else None
    if not isinstance(windows, list):
        return []
    return [w["id"] for w in windows if isinstance(w, dict) and isinstance(w.get("id"), str)]


def _count_saved_tabs(node: Any) -> int:
    """How many saved tab definitions sit anywhere under ``node``."""
    if isinstance(node, list):
        return sum(_count_saved_tabs(value) for value in node)
    if not isinstance(node, dict):
        return 0
    tabs = node.get("tabs")
    own = sum(1 for tab in tabs if isinstance(tab, dict)) if isinstance(tabs, list) else 0
    return own + sum(_count_saved_tabs(v) for k, v in node.items() if k != "tabs")


def last_session_window_tab_count(config_dir: Path, label: str) -> int:
    """Tabs ``last-session.json`` records in window ``label``'s tab groups (#1925).

    Unlike :func:`last_session_windows` this tells a save written after a tab
    moved into the window apart from an older one that only listed the window
    (empty) — the window is recorded from the moment it opens (#4017).
    """
    try:
        data = json.loads((config_dir / "last-session.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0
    groups = data.get("tabGroups") if isinstance(data, dict) else None
    if not isinstance(groups, list):
        return 0
    return sum(
        _count_saved_tabs(group.get("layout"))
        for group in groups
        if isinstance(group, dict) and group.get("windowId") == label
    )


class WindowsUi(HarnessMixin):
    """Open, populate, and close native windows via the multi-window bridge."""

    def open_new_window(self) -> Driver:
        """Press the "New Window" shortcut and return the new window's driver.

        Drives the real keybinding (Ctrl+Shift+N, Cmd+Shift+N on macOS) rather
        than a store action, so the app's shortcut → ``openNewWindow`` path runs.
        A new window may reuse a closed window's label (#8681), so it is told
        apart by its new bridge connection, not by its label.
        """
        before = self.driver.window_connections()
        modifier = {"meta": True} if sys.platform == "darwin" else {"ctrl": True}
        self.driver.press_key("N", SHORTCUT_FOCUS_TARGET, shift=True, **modifier)
        return self.driver.wait_for_window(newer_than=before)

    def secondary_window(self) -> Optional[Driver]:
        """A driver for some already-open non-main window, or ``None``."""
        others = [label for label in self.driver.windows() if label != "main"]
        return self.driver.window(others[0]) if others else None

    def live_session_id(self, driver: Driver, tab_id: str) -> str:
        """Wait until tab ``tab_id`` in ``driver``'s window has a backend session."""

        def session() -> Optional[str]:
            tab = next((t for t in window_tabs(driver) if t.get("id") == tab_id), None)
            return (tab or {}).get("sessionId")

        return self.wait(session, what=f"tab {tab_id} to bind a backend session")

    def _open_move_submenu(self, source: Driver, trigger: str) -> None:
        """Open the "… to window ▸" submenu behind ``trigger`` in ``source``'s window.

        Every move-to-window menu renders the one ``MoveToWindowSubmenu``, whose
        surface is ``<trigger>-submenu``. The trigger is clicked until that
        surface shows: Radix closes a submenu whose focus leaves it, and in a
        window a group move has just created the terminals can still be
        mounting (#9627), so the first open may be closed again at once, and a
        user would simply point at the row again. A click on an open trigger
        leaves it open, so a repeated click never shuts it.
        """
        submenu = f"{trigger}-submenu"

        def opened() -> bool:
            if source.exists(submenu):
                return True
            source.click(trigger)
            return source.exists(submenu)

        self.wait(opened, interval=0.5, what=f"the {trigger} submenu to open")

    def _open_tab_move_to(self, source: Driver, tab_id: str) -> None:
        """Right-click tab ``tab_id`` in ``source`` and open its "Move to" submenu (#9916)."""
        source.context_menu(f"tab-{tab_id}")
        self.wait(lambda: source.exists("tab-context-move-to"), what="the Move to item")
        self._open_move_submenu(source, "tab-context-move-to")

    def move_tab_to_window(self, source: Driver, tab_id: str, target_label: str) -> None:
        """Move tab ``tab_id`` from ``source``'s window into window ``target_label``.

        Uses the tab context menu's "Move to ▸ <window>" row (#1901, #9916);
        the menu lists the live windows when it opens.
        """
        self._open_tab_move_to(source, tab_id)
        item = f"tab-context-move-window-{target_label}"
        self.wait(lambda: source.exists(item), what=f"the {target_label} entry in Move to")
        source.click(item)

    def move_panel_to_window(self, source: Driver, tab_id: str, target_label: str) -> None:
        """Move every tab of ``tab_id``'s panel in ``source`` into window ``target_label``.

        Uses the tab context menu's "Move to ▸ Whole panel to window ▸ <window>"
        submenu (#8685, #9916), the window picker for the whole panel.
        """
        self._open_tab_move_to(source, tab_id)
        self.wait(
            lambda: source.exists("tab-context-move-all-window"),
            what="the Whole panel to window submenu trigger",
        )
        self._open_move_submenu(source, "tab-context-move-all-window")
        item = f"tab-context-move-all-window-{target_label}"
        self.wait(
            lambda: source.exists(item), what=f"the {target_label} entry in Move panel to window"
        )
        source.click(item)

    def move_group_to_window(
        self, source: Driver, group_id: str, target_label: Optional[str]
    ) -> None:
        """Move tab group ``group_id`` of ``source``'s window to another window.

        Uses the group chip's context menu, "Move group to window ▸" (#8685):
        ``target_label`` picks an open window, ``None`` picks "New window". The
        destination rebuilds the group with its name, color and layout (#8697).
        Chips show only while the window has two or more groups.
        """
        source.context_menu(f"tab-group-chip-{group_id}")
        self.wait(
            lambda: source.exists(GROUP_MOVE_WINDOW),
            what="the Move group to window submenu trigger",
        )
        self._open_move_submenu(source, GROUP_MOVE_WINDOW)
        if target_label is None:
            item = "tab-group-ctx-move-window-new"
        else:
            item = f"tab-group-ctx-move-window-{target_label}"
        self.wait(lambda: source.exists(item), what=f"the {item} entry in Move group to window")
        source.click(item)

    def move_group_to_new_window(self, source: Driver, group_id: str) -> Driver:
        """Move tab group ``group_id`` into a new window; return that window's driver."""
        before = self.driver.window_connections()
        self.move_group_to_window(source, group_id, None)
        return self.driver.wait_for_window(newer_than=before)

    def move_all_tabs_via_gear(self, source: Driver, target_label: str) -> None:
        """Move every tab of ``source``'s window into window ``target_label``.

        Uses the gear menu's "Move all tabs to window ▸" (#8698), shown while the
        window holds a tab. An emptied secondary window then closes; the main
        window never does.
        """
        source.click(SHORTCUT_FOCUS_TARGET)
        self.wait(
            lambda: source.exists(GEAR_MOVE_ALL_TABS),
            what="the gear menu's Move all tabs to window trigger",
        )
        self._open_move_submenu(source, GEAR_MOVE_ALL_TABS)
        item = f"settings-menu-move-all-tabs-{target_label}"
        self.wait(
            lambda: source.exists(item), what=f"the {target_label} entry in Move all tabs to window"
        )
        source.click(item)

    def move_all_tabs_via_palette(self, source: Driver, target_label: str) -> None:
        """Move every tab of ``source``'s window into window ``target_label``.

        Runs the command palette's "Move all tabs to window…" (#8698) and picks
        the window in its sub-picker. The palette opens with its real chord
        (Cmd+P on macOS, Ctrl+Shift+P elsewhere), pressed on a control that is
        not a terminal so xterm does not swallow it.
        """
        mac = sys.platform == "darwin"
        source.press_key("p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: source.exists(PALETTE_INPUT), what="the command palette")
        source.type(PALETTE_INPUT, "Move all tabs to window")
        self.wait(
            lambda: source.exists(PALETTE_MOVE_ALL_TABS),
            what="the palette's Move all tabs to window command",
        )
        source.click(PALETTE_MOVE_ALL_TABS)
        item = f"command-palette-item-move-all-tabs:{target_label}"
        self.wait(lambda: source.exists(item), what=f"the {target_label} row in the window picker")
        source.click(item)

    def wait_for_session_tab(self, driver: Driver, session_id: str) -> dict[str, Any]:
        """Wait until ``driver``'s window shows a tab bound to ``session_id``."""
        return self.wait(
            lambda: find_tab_by_session(driver, session_id),
            what=f"a tab for session {session_id} in window {driver.window_label!r}",
        )

    def wait_for_terminal_text(
        self, driver: Driver, tab_id: str, needle: str, *, timeout: Optional[float] = None
    ) -> str:
        """Poll a terminal tab in ``driver``'s window until it contains ``needle``."""

        def read() -> Optional[str]:
            text = driver.read_terminal(tab_id)
            return text if needle in text else None

        what = f"{needle!r} in window {driver.window_label!r}"
        if timeout is None:
            return self.wait(read, what=what)
        return self.wait(read, timeout=timeout, what=what)

    def send_to_terminal(self, driver: Driver, tab_id: str, command: str) -> None:
        """Type ``command`` into a terminal tab of ``driver``'s window (retrying).

        A re-attached session can take a moment before it accepts input again;
        a failed send transmits nothing, so retrying never double-sends.
        """

        def send() -> bool:
            driver.terminal_input(command, tab_id)
            return True

        self.wait(send, what=f"window {driver.window_label!r} to accept terminal input")

    def echo_in_terminal(self, driver: Driver, tab_id: str, marker: str) -> str:
        """Echo ``marker`` once in a terminal tab of ``driver``'s window; wait for it.

        The marker is typed split (``echo MW_''X``, one word in pwsh and in
        bash), so only the echo's output matches, never the typed line. It is
        typed once: lost input here has no known cause, so it fails visibly and
        the app log's ``Sending input`` line shows what was written (#6361).
        """
        head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
        self.send_to_terminal(driver, tab_id, f"echo {head}''{tail}")
        return self.wait_for_terminal_text(driver, tab_id, marker)

    def request_quit(self) -> None:
        """Ask termiHub to quit the way a user does and wait for its decision dialog.

        Windows and Linux quit from the gear menu's Quit (#7187). macOS has no
        such item (Cmd+Q is the native app menu, which the bridge cannot press),
        so there the main window is closed instead: the same decision dialog
        with the same loss rows answers it. Cancel the dialog with
        ``CLOSE_DIALOG_CANCEL`` to keep the app running.
        """
        if sys.platform == "darwin":
            self.driver.close_window()
        else:
            self.driver.click(SHORTCUT_FOCUS_TARGET)
            self.wait(lambda: self.driver.exists(GEAR_QUIT), what="the gear menu's Quit")
            self.driver.click(GEAR_QUIT)
        self.wait(lambda: self.driver.exists(CLOSE_DIALOG), what="the quit decision dialog")

    def request_close(self, driver: Driver) -> None:
        """Ask ``driver``'s window to close through the OS close path (#1903)."""
        driver.close_window()

    def close_dialog_open(self, driver: Driver) -> bool:
        """Whether the close-with-live-tabs decision dialog is up in that window."""
        try:
            return driver.exists(CLOSE_DIALOG)
        except BridgeError:
            return False
