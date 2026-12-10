"""Tab kinds, tab colors and the window come back after a clean restart (#7069).

#7057 saves every tab kind by reference, each tab's color and each window's
position and size, and restores them on the next launch. Rust and vitest tests
cover the parts and ``tests/visual/restoredMixedWorkspace.spec.ts`` captures a
restored workspace; this suite drives the whole journey in the real app:

1. Turn "Restore Last Session on Startup" to ``always`` in Settings, saved to
   ``settings.json`` (a live-region patch is lost to the next layout write).
2. Lay out a renamed local terminal and a saved file in the editor in the left
   panel, and a Ping tool in the right one; give each tab its own color.
3. Move and resize the main window somewhere it was not.
4. Wait until ``last-session.json`` holds exactly those tabs, colors and the
   window rect (it is saved on every change, not on quit).
5. Quit termiHub the normal way (``AppHandle::exit``), not a kill.
6. Launch it again and assert every panel's tabs come back with the same
   title, kind, color and file, and the window at the same position and size,
   to the pixel.

No containers: every tab is local. The guided-manual class at the bottom
covers what the bridge cannot drive: a maximized window, and a saved window
whose monitor is gone. The comparisons are pure functions of
``termihub_harness.restart_restore``, tested without an app in
``tests/test_restart_restore.py``.
"""

from __future__ import annotations

import uuid

import pytest

from termihub_harness import (
    EditorUi,
    FilesUi,
    LayoutUi,
    ManualUi,
    NetworkToolsUi,
    ProjectionHarness,
    RestartRestoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
)
from termihub_harness.restart_restore import kinds_of

pytestmark = pytest.mark.integration


class _RestartRestoreSuite(
    RestartRestoreUi,
    ProjectionHarness,
    NetworkToolsUi,
    EditorUi,
    FilesUi,
    SidebarUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    LayoutUi,
    SystemTest,
):
    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the tab rename or color dialog open.
        self.dismiss_modals("tab-context-rename")


class TestRestartRestoreUi(_RestartRestoreSuite):
    """Kinds, colors and geometry survive a clean quit and relaunch."""

    def test_tab_kinds_colors_and_window_geometry_survive_a_clean_restart(self):
        tag = uuid.uuid4().hex[:6]
        try:
            self.restore_last_session_always()
            tabs = self.build_mixed_tabs(tag)
            assert kinds_of(tabs) == {"terminal", "editor", "network-tool"}, tabs
            assert all(tab.color for panel in tabs for tab in panel), tabs
            geometry = self.place_window()
            self.wait_session_saved(tabs, geometry)
            self.delay4user(2, reason="mixed, colored tabs in a moved window")

            self.quit_cleanly()
            self.relaunch_restoring()

            self.wait_restored(tabs, geometry)
            self.delay4user(2, reason="tabs, colors and window restored")
        finally:
            self.remove_home_file(tag)


class TestGuidedRestartRestoreWindow(ManualUi, _RestartRestoreSuite):
    """A maximized window and a lost monitor: what the bridge cannot drive."""

    @pytest.mark.manual
    def test_maximized_window_and_lost_monitor_restore(self):
        self.restore_last_session_always()
        self.ensure_terminal()
        self.manual_step(
            "Maximize the termiHub test window (double-click its title bar or use the green "
            "button with Option held on macOS), then wait two seconds.",
            "The window fills the screen.",
        )
        self.quit_cleanly()
        self.relaunch_restoring()
        self.manual_observe(
            "The harness quit termiHub and launched it again.",
            "The window comes back maximized on the same monitor.",
        )
        if not self.manual_confirm("Is a second monitor connected?"):
            pytest.skip("the lost-monitor half needs a second monitor")
        self.manual_step(
            "Un-maximize the window, drag it fully onto the second monitor, then wait two "
            "seconds.",
            "The window is on the second monitor.",
        )
        self.quit_cleanly()
        self.manual_step(
            "Disconnect or disable the second monitor, then continue.",
            "Only one monitor is left.",
        )
        self.relaunch_restoring()
        self.manual_observe(
            "The harness launched termiHub again.",
            "The window opens fully on the remaining monitor, with the size it had.",
        )
