"""The "changed" Settings search filter in the real app (#7938, feature #7920).

Typing **changed** in Settings search lists only the settings that differ from
their default, each with its **Reset to default**; a reset setting drops out of
the list, and with nothing changed the search says every setting is at its
default. The vitest guards (``SettingsPanel.changedFilter.test.tsx``) pin the
filter against a seeded store; this suite drives it end to end: the switch and
the select are changed through the real controls and saved to
``settings.json``, and the reset goes through the real save path.

The harness seeds two settings away from their default in every profile
(``profile_defaults.hermetic_defaults``: no automatic update check, never
restore the last session). The test resets them from the "changed" list first,
which is the reset path under test as well, so the list it grades holds only
what the test changed. Resetting the update check turns it back on, so the
suite points the update client at a loopback feed: the frontend's startup
check, a few seconds after launch, must not reach GitHub.
"""

from __future__ import annotations

import pytest

from termihub_harness import SettingsUi, SystemTest
from termihub_harness.release_feed import HTTP_BASE_ENV, ReleaseFeed
from termihub_harness.ui.settings import SETTINGS_REGION

pytestmark = pytest.mark.integration

SEARCH = "settings-search-input"
NO_RESULTS = "settings-no-results"
ANNOUNCER = "app-announcer-polite"
NAV_DIMMED = "settings-nav__item--dimmed"

#: The switch and the select the test changes: (category, control testid,
#: settings key, changed value).
SWITCH = ("terminal", "settings-terminal-combine-emoji", "combineEmoji", True)
SELECT = ("terminal", "settings-cursor-style", "cursorStyle", "bar")

#: The Reset to default buttons of the settings the harness profile holds away
#: from their default.
HARNESS_SEEDED = (
    "update-auto-check-reset",
    "settings-restore-last-session-mode-reset",
)

#: Controls of settings that stay at their default; none of them may be listed.
UNCHANGED_CONTROLS = (
    "settings-cursor-blink",
    "settings-scrollback-buffer",
    "settings-copy-on-select",
    "settings-default-horizontal-scrolling",
    "settings-experimental-features",
)

EVERY_DEFAULT = "Every setting is at its default."


class TestSettingsChangedFilter(SettingsUi, SystemTest):
    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        feed = ReleaseFeed()
        request.addfinalizer(feed.close)
        return {**super().extra_app_env(request), HTTP_BASE_ENV: feed.base}

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        if self.driver.exists(SEARCH):
            self._search("")

    # ── helpers ──────────────────────────────────────────────────────────────
    def _search(self, query: str) -> None:
        """Type ``query`` into Settings search, replacing what it held."""
        self.wait(lambda: self.driver.exists(SEARCH), what="the settings search field")
        self.driver.type(SEARCH, query)

    def _announced(self, text: str) -> None:
        """Wait until the search's live region says ``text`` (e.g. "2 settings match")."""
        self.wait(
            lambda: text in (self.driver.get_text(ANNOUNCER) or ""),
            what=f"the settings search to announce {text!r}",
        )

    def _no_results_title(self) -> str:
        return self.driver.get_text(NO_RESULTS) if self.driver.exists(NO_RESULTS) else ""

    def _reset(self, reset_testid: str) -> None:
        self.wait(lambda: self.driver.exists(reset_testid), what=f"the {reset_testid} button")
        self.driver.click(reset_testid)
        self.wait(
            lambda: not self.driver.exists(reset_testid),
            what=f"{reset_testid} to drop out of the changed list",
        )

    # ── the test ─────────────────────────────────────────────────────────────
    def test_changed_search_lists_only_changed_settings(self):
        self.open_settings_tab()

        # The harness's own non-defaults are listed, and their reset takes them
        # out of the list; with them gone nothing differs from its default.
        self._search("changed")
        for reset in HARNESS_SEEDED:
            self._reset(reset)
        self.wait(
            lambda: EVERY_DEFAULT in self._no_results_title(),
            what=f"the changed search to say {EVERY_DEFAULT!r}",
        )
        self.delay4user(2, reason="nothing changed: every setting is at its default")

        # Change one switch and one select through the real controls.
        self._search("")
        category, switch, switch_key, _ = SWITCH
        self.set_setting_toggle(category, switch, key=switch_key, on=True)
        category, select, select_key, select_value = SELECT
        self.select_setting(category, select, select_value, key=select_key, expected=select_value)

        # "changed" lists exactly those two, each with Reset to default.
        self._search("changed")
        self.wait(
            lambda: self.driver.exists(f"{switch}-reset") and self.driver.exists(f"{select}-reset"),
            what="the changed switch and select with Reset to default",
        )
        self._announced("2 settings match")
        assert not self.driver.exists(NO_RESULTS), "the changed search found nothing"
        for control in UNCHANGED_CONTROLS:
            assert not self.driver.exists(control), f"{control} is at its default but listed"
        # The nav marks Terminal, the one category with a changed setting.
        assert NAV_DIMMED not in (self.driver.get_attribute("settings-nav-terminal", "class") or "")
        assert NAV_DIMMED in (self.driver.get_attribute("settings-nav-general", "class") or "")
        self.delay4user(2, reason="changed lists the switch and the select")

        # Reset the switch: it leaves the list, the select stays.
        self._reset(f"{switch}-reset")
        self.wait(
            lambda: self.projection_region_cache(SETTINGS_REGION).get(switch_key) is not True,
            what=f"{switch_key} back at its default",
        )
        self.wait(lambda: not self.driver.exists(switch), what=f"{switch} to leave the list")
        assert self.driver.exists(f"{select}-reset"), "resetting the switch dropped the select"
        self._announced("1 setting matches")
        self.delay4user(2, reason="the reset switch left the changed list")

        # Reset the select too: nothing is changed any more.
        self._reset(f"{select}-reset")
        self.wait(
            lambda: EVERY_DEFAULT in self._no_results_title(),
            what=f"the changed search to say {EVERY_DEFAULT!r} again",
        )
        self._search("")
