"""Product run: tab kinds, tab colors and the window survive a restart (#7069).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). The same journey as ``test_restart_restore_ui.py``, recorded
step by step with a capture of each screen:

1. **layout**: a renamed local terminal and a saved file in the editor in the
   left panel, a Ping tool in the right one, each tab with its own color.
2. **window**: the main window moved and resized somewhere new, and the last
   session saved with the tabs, colors and window rect.
3. **restored**: after a clean quit and a relaunch, every tab is back with its
   title, kind, color and file, and the window at the same position and size.

No sshd and no container. The comparisons are pure functions of
``termihub_harness.restart_restore``, tested without an app in
``tests/test_restart_restore.py``.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from termihub_harness import (
    EditorUi,
    FilesUi,
    LayoutUi,
    NetworkToolsUi,
    ProjectionHarness,
    RestartRestoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.restart_restore import kinds_of


@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunRestartRestore(
    ProductRunUi,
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
    phase = "Restart restore"

    def reset_before_rerun(self) -> None:
        self.dismiss_modals("tab-context-rename")

    def test_10_kinds_colors_and_window_survive_a_restart(self):
        tag = uuid.uuid4().hex[:6]
        record: dict[str, Any] = {}
        try:
            with self.step(
                "restart.restore.layout",
                "Tabs of several kinds, each with its own color",
                expect="a split: on the left a terminal and a text file in the editor, on the "
                "right a Ping tool; the tabs carry a red, a green and a purple color mark",
            ):
                self.restore_last_session_always()
                tabs = self.build_mixed_tabs(tag)
                record["tabs"] = tabs
                self.evidence(f"tabs: {[[str(t) for t in panel] for panel in tabs]}")
                assert kinds_of(tabs) == {"terminal", "editor", "network-tool"}, tabs
                assert all(tab.color for panel in tabs for tab in panel), tabs

            with self.step(
                "restart.restore.window",
                "The window is moved and resized, and the session is saved",
                expect="the same layout in a smaller window, moved away from the corner",
            ):
                self.require("restart.restore.layout")
                geometry = self.place_window()
                record["geometry"] = geometry
                self.evidence(f"window: {geometry}")
                self.wait_session_saved(record["tabs"], geometry)

            with self.step(
                "restart.restore.restored",
                "After a clean quit and a relaunch the tabs, colors and window come back",
                expect="the same split, tabs, color marks and window position and size as "
                "before the restart",
            ):
                self.require("restart.restore.window")
                self.quit_cleanly()
                self.relaunch_restoring()
                self.wait_restored(record["tabs"], record["geometry"])
                self.evidence(f"restored window: {self.live_geometry().outer}")
        finally:
            self.remove_home_file(tag)
