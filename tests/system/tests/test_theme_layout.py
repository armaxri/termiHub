"""Theme switching and the Customize Layout dialog.

Theme changes are verified through both
the persisted ``settings.theme`` and the resulting ``:root`` CSS variables; layout
toggles are verified through ``layoutConfig`` plus the presence of the affected
chrome (the status bar).

Out of scope for the bridge: activity-bar position and tab-border accent, which
are pixel geometry / element ordering.
"""

import pytest

from termihub_harness import SETTINGS_REGION, SettingsUi, SystemTest, TabsUi

pytestmark = pytest.mark.integration

THEME_SELECT = "appearance-theme-select"


class TestThemeLayout(TabsUi, SettingsUi, SystemTest):
    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the Customize Layout dialog (or the gear
        # menu) open, plus the Settings tab; the rerun would click the gear
        # behind the dialog (#4834). The layout toggles are compared to their
        # value before each test, so they need no reset.
        self.dismiss_modals("layout-close")
        self.reset_tabs()

    def _open_customize_layout(self) -> None:
        self.driver.click("activity-bar-settings")
        self.wait(lambda: self.driver.exists("settings-menu-customize-layout"), what="the gear menu")
        self.driver.click("settings-menu-customize-layout")
        self.wait(lambda: self.driver.exists("layout-close"), what="the customize layout dialog")

    def test_switching_theme_updates_state_and_css_variables(self):
        self.open_settings_category("appearance")
        self.wait(lambda: self.driver.exists(THEME_SELECT), what="the theme selector")

        self.driver.select(THEME_SELECT, "light")
        self.wait(
            lambda: self.projection_region_cache(SETTINGS_REGION).get("theme") == "light",
            what="light theme",
        )
        light_bg = self.driver.get_computed_style("--bg-primary")
        self.delay4user(2, reason="light theme applied")

        self.driver.select(THEME_SELECT, "dark")
        self.wait(
            lambda: self.projection_region_cache(SETTINGS_REGION).get("theme") == "dark",
            what="dark theme",
        )
        dark_bg = self.driver.get_computed_style("--bg-primary")
        self.delay4user(2, reason="dark theme applied")

        assert light_bg and dark_bg and light_bg != dark_bg
        self.close_all_tabs()

    def test_customize_layout_toggles_the_status_bar(self):
        self._open_customize_layout()
        before = self.driver.get_state("layoutConfig.statusBarVisible")

        self.driver.click("layout-statusbar-visible")
        self.wait(
            lambda: self.driver.get_state("layoutConfig.statusBarVisible") != before,
            what="the status-bar flag to flip",
        )
        # The status-bar chrome follows the flag.
        visible = self.driver.get_state("layoutConfig.statusBarVisible")
        assert self.driver.exists("status-bar") == visible
        # Under Visible, one line says what stays shown when it is off (#9500).
        assert "active schedules and running automations" in self.driver.get_text(
            "layout-statusbar-hint"
        )
        # The top-right pill stands in only for a hidden bar, and then carries
        # the bar's own bell, Schedules or Automations chip, never something
        # else (#9500, #9552).
        if visible:
            assert not self.driver.exists("status-bar-pill")
        elif self.driver.exists("status-bar-pill"):
            chips = ("notification-bell", "schedule-status", "automation-run-status")
            assert any(self.driver.exists(chip) for chip in chips)

        self.driver.click("layout-statusbar-visible")  # restore
        self.wait(
            lambda: self.driver.get_state("layoutConfig.statusBarVisible") == before,
            what="the status-bar flag restored",
        )
        self.driver.click("layout-close")

    def test_customize_layout_toggles_sidebar_visibility(self):
        self._open_customize_layout()
        before = self.driver.get_state("layoutConfig.sidebarVisible")

        self.driver.click("layout-sidebar-visible")
        self.wait(
            lambda: self.driver.get_state("layoutConfig.sidebarVisible") != before,
            what="the sidebar-visible flag to flip",
        )
        self.driver.click("layout-sidebar-visible")  # restore
        self.wait(
            lambda: self.driver.get_state("layoutConfig.sidebarVisible") == before,
            what="the sidebar-visible flag restored",
        )
        self.driver.click("layout-close")
