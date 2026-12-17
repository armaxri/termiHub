"""Lay out tabs of several kinds, place the window, quit and relaunch (#7069).

``RestartRestoreUi`` drives the live restart check of #7057's restore: tab
kinds, tab colors and the main window's position and size. It is shared by the
integration suite (``tests/test_restart_restore_ui.py``) and the product-run
step (``tests/test_product_run_restart_restore.py``). Every comparison it makes
is a pure function of :mod:`termihub_harness.restart_restore`, tested without
an app.

The suite combining it must also mix in ``TabsUi``, ``TerminalUi``,
``LayoutUi``, ``SidebarUi``, ``FilesUi``, ``EditorUi``, ``NetworkToolsUi`` and
``SettingsUi``.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Optional, Sequence

from ..restart_restore import (
    SavedGeometry,
    TabRecord,
    clamp_problems,
    geometry_problems,
    live_tabs,
    pick_target_geometry,
    saved_group_tabs,
    saved_window_geometry,
    tab_problems,
    target_problems,
)
from ..window_layout import WindowGeometry
from .base import HarnessMixin
from .lookups import active_leaf, iter_tabs

LAST_SESSION_FILE = "last-session.json"
#: Settings > Sessions > Startup: "Restore Last Session on Startup".
RESTORE_MODE_CATEGORY = "sessions"
RESTORE_MODE_SELECT = "settings-restore-last-session-mode"
SPLIT_H = "terminal-view-split-horizontal"
#: One preset swatch per tab (``ColorPickerDialog.tsx``), so each restores its own.
TAB_COLORS = ("#ef4444", "#22c55e", "#8b5cf6")
#: How long a clean quit may take.
EXIT_TIMEOUT = 60.0
#: How long the relaunched app may take to restore the layout and the window.
RESTORE_TIMEOUT = 60.0


class RestartRestoreUi(HarnessMixin):
    """Build a mixed, colored layout, place the window, quit cleanly, relaunch."""

    if TYPE_CHECKING:  # borrowed from the mixins suites combine this with
        app: Any
        config_dir: Path

        def close_all_tabs(self) -> None: ...
        def ensure_terminal(self) -> None: ...
        def leaf_count(self, node: Any = None) -> int: ...
        def open_file_browser(self) -> str: ...
        def open_file_in_editor(self, name: str, *, via: str = "menu") -> None: ...
        def open_tool_panel(self, tool: str, panel_testid: str) -> None: ...
        def write_settings_file(self, **fields: Any) -> None: ...
        def restart_app(
            self, between: Optional[Callable[[], None]] = None, *, args: Sequence[str] = ()
        ) -> None: ...
        def select_setting(
            self, category: str, test_id: str, value: str, *, key: str, expected: Any
        ) -> None: ...

    # ── Settings ─────────────────────────────────────────────────────────────
    def restore_last_session_always(self) -> None:
        """Turn on "Restore Last Session on Startup" in Settings, saved to disk.

        Not a ``settings.patch`` of the live region: that never reaches
        ``settings.json`` (#4017), and the layout write a sidebar switch makes
        (opening Files or Network tools) builds on the saved document (#7143).
        It wrote the saved ``never`` back over the live ``always``, so the app
        skipped every last-session save and the file stayed empty (#7069).
        """
        self.select_setting(
            RESTORE_MODE_CATEGORY,
            RESTORE_MODE_SELECT,
            "always",
            key="restoreLastSessionMode",
            expected="always",
        )

    # ── Files ────────────────────────────────────────────────────────────────
    def app_home(self) -> Path:
        """The home directory of the app's shells (a scratch one in a product run).

        The folder the browser opens: ``USERPROFILE`` on Windows, ``HOME``
        elsewhere, as ``FilesUi.shell_home`` reads it. A product run sets a
        scratch ``HOME`` on Windows too, which the Windows app does not use.
        """
        env = self.app.launch_env()
        if sys.platform == "win32":
            home = env.get("USERPROFILE") or env.get("HOME")
        else:
            home = env.get("HOME") or env.get("USERPROFILE")
        return Path(home) if home else Path.home()

    def saved_session(self) -> Any:
        """The parsed ``last-session.json``, or ``None`` while there is none."""
        try:
            return json.loads((self.config_dir / LAST_SESSION_FILE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    # ── Tabs ─────────────────────────────────────────────────────────────────
    def tab_records(self) -> list[list[TabRecord]]:
        """The active group's panels and tabs as a restart must keep them."""
        return live_tabs(self.driver.get_state("rootPanel"), self.driver.get_state("tabColors"))

    def rename_tab_to(self, tab_id: str, title: str) -> None:
        self.driver.context_menu(f"tab-{tab_id}")
        self.wait(lambda: self.driver.exists("tab-context-rename"), what="the tab rename item")
        self.driver.click("tab-context-rename")
        # The title turns into the inline rename field (#7929).
        field = f"tab-rename-input-{tab_id}"
        self.wait(lambda: self.driver.exists(field), what="the inline rename field")
        self.driver.type(field, title)
        self.driver.press_key("Enter", field)
        self.wait(
            lambda: any(
                t.get("id") == tab_id and t.get("title") == title
                for t in iter_tabs(self.driver.get_state("rootPanel"))
            ),
            what=f"tab {tab_id} to be titled {title!r}",
        )

    def color_tab(self, tab_id: str, color: str) -> None:
        """Give tab ``tab_id`` a preset ``color`` through "Set color…"."""
        self.driver.context_menu(f"tab-{tab_id}")
        self.wait(lambda: self.driver.exists("tab-context-set-color"), what="the set-color item")
        self.driver.click("tab-context-set-color")
        self.wait(lambda: self.driver.exists("color-picker-apply"), what="the color picker")
        self.driver.click(f"color-picker-swatch-{color.lstrip('#')}")
        self.driver.click("color-picker-apply")
        self.wait(
            lambda: (self.driver.get_state(f"tabColors.{tab_id}") or "").lower() == color,
            what=f"tab {tab_id} to be colored {color}",
        )
        self.wait(
            lambda: not self.driver.exists("color-picker-apply"), what="the color picker to close"
        )

    def _new_tab_id(self, before: set[str]) -> str:
        def added() -> Optional[str]:
            ids = [t["id"] for t in iter_tabs(self.driver.get_state("rootPanel")) if "id" in t]
            return next((i for i in ids if i not in before), None)

        return self.wait(added, what="the new tab")

    def _tab_ids(self) -> set[str]:
        return {t["id"] for t in iter_tabs(self.driver.get_state("rootPanel")) if "id" in t}

    def build_mixed_tabs(self, tag: str) -> list[list[TabRecord]]:
        """Lay out a terminal, an editor and a network tool, each with a color.

        The left panel holds a renamed local terminal and a saved file open in
        the editor; the right panel holds a Ping tool. The terminal is left
        shown. Returns the layout as :func:`live_tabs` reads it.
        """
        self.close_all_tabs()
        self.ensure_terminal()
        self.wait(lambda: self.leaf_count() == 1, what="a single panel")
        terminal = next(iter(self._tab_ids()))
        self.rename_tab_to(terminal, f"rr-{tag}-shell")

        name = f"rr_{tag}.txt"
        (self.app_home() / name).write_bytes(b"restored after a restart\n")
        self.open_file_browser()
        before = self._tab_ids()
        self.open_file_in_editor(name)
        editor = self._new_tab_id(before)

        self.driver.click(SPLIT_H)
        self.wait(lambda: self.leaf_count() == 2, what="a second panel")
        before = self._tab_ids()
        self.open_tool_panel("ping", "ping-panel")
        tool = self._new_tab_id(before)

        for tab_id, color in zip((terminal, editor, tool), TAB_COLORS):
            self.color_tab(tab_id, color)
        self.driver.click(f"tab-{terminal}")
        self.wait(
            lambda: (active_leaf(self.driver) or {}).get("activeTabId") == terminal,
            what="the terminal tab to be shown",
        )
        return self.tab_records()

    def remove_home_file(self, tag: str) -> None:
        try:
            os.remove(self.app_home() / f"rr_{tag}.txt")
        except OSError:
            pass

    # ── Window geometry ──────────────────────────────────────────────────────
    def live_geometry(self) -> WindowGeometry:
        return WindowGeometry.from_bridge(self.driver.window_geometry())

    def place_window(self) -> SavedGeometry:
        """Move and resize the main window somewhere new; return its saved form."""
        target = pick_target_geometry(self.live_geometry())
        self.driver.resize_window(target.width, target.height)
        self.driver.move_window(target.x, target.y)
        seen: dict[str, Any] = {}

        def placed() -> bool:
            seen["problems"] = target_problems(target, self.live_geometry())
            return not seen["problems"]

        try:
            self.wait(placed, what="the window to move and resize")
        except AssertionError as exc:
            raise AssertionError(f"{exc}; {seen.get('problems')}") from exc
        live = self.live_geometry()
        saved = SavedGeometry.from_live(live)
        # A rect the restore's clamp moves cannot come back to the pixel (#7069).
        problems = clamp_problems(saved, live)
        assert not problems, f"the placed window would not restore as it is: {problems}"
        return saved

    # ── Save, quit, relaunch ─────────────────────────────────────────────────
    def wait_session_saved(
        self, tabs: list[list[TabRecord]], geometry: SavedGeometry
    ) -> None:
        """Wait until ``last-session.json`` holds ``tabs`` and the window ``geometry``."""
        seen: dict[str, Any] = {}

        def saved() -> bool:
            doc = self.saved_session()
            groups = saved_group_tabs(doc)
            problems = [f"{len(groups)} saved groups, want 1"] if len(groups) != 1 else []
            if groups and len(groups) == 1:
                problems += tab_problems(tabs, groups[0])
            problems += geometry_problems(
                geometry, saved_window_geometry(doc), what="the saved window"
            )
            seen["problems"] = problems
            return not problems

        try:
            self.wait(saved, what="the last session to hold the tabs and the window")
        except AssertionError as exc:
            raise AssertionError(f"{exc}; {seen.get('problems')}") from exc

    def quit_cleanly(self) -> None:
        """Quit termiHub the normal way (``AppHandle::exit``) and wait for it."""
        self.driver.exit_app()
        assert self.app.wait_exited(EXIT_TIMEOUT), f"termiHub did not quit in {EXIT_TIMEOUT}s"

    def relaunch_restoring(self) -> None:
        """Launch again with the last session restored on startup."""
        # The live settings.patch never reaches settings.json (#4017).
        self.restart_app(
            between=lambda: self.write_settings_file(restoreLastSessionMode="always")
        )

    def restored_problems(
        self, tabs: list[list[TabRecord]], geometry: SavedGeometry
    ) -> list[str]:
        """What the relaunched app did not bring back (empty: everything)."""
        problems = tab_problems(tabs, self.tab_records())
        problems += geometry_problems(
            geometry, SavedGeometry.from_live(self.live_geometry()), what="the restored window"
        )
        return problems

    def wait_restored(self, tabs: list[list[TabRecord]], geometry: SavedGeometry) -> None:
        """Wait until the tabs, their colors and the window are back, exactly."""
        seen: dict[str, Any] = {}

        def restored() -> bool:
            seen["problems"] = self.restored_problems(tabs, geometry)
            return not seen["problems"]

        try:
            self.wait(restored, timeout=RESTORE_TIMEOUT, what="the restored layout and window")
        except AssertionError as exc:
            raise AssertionError(
                f"{exc}; {seen.get('problems')}; {self._geometry_note()}"
            ) from exc

    def _geometry_note(self) -> str:
        """The live window and its work area, for a failure message."""
        try:
            live = self.live_geometry()
            return (
                f"window outer {live.outer}, inner {live.inner}, scale {live.scale}, "
                f"work area {live.work_area()}"
            )
        except Exception as exc:  # noqa: BLE001 - only a diagnostic
            return f"no window geometry ({exc})"
