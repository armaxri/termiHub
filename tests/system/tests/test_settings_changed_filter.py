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
check, a few seconds after launch, must not reach GitHub. The feed offers no
release, so no update popup opens over the page's controls (#9240).

The second test drives the **Changed · N** chip, **Reset this page** and the
per-setting **Reset to default** with their Undo (#8922, feature #8912): one
Terminal setting and one keyboard shortcut are changed, the chip counts both
and lists both, the page reset and its Undo round-trip the setting through
``settings.json``, and a field's reset leaves the focus on the field's control
and offers its own Undo. It leaves the harness's seeded settings alone and
counts from the chip's reading on entry (#9240).
"""

from __future__ import annotations

import sys
import time

import pytest

from termihub_harness import SettingsUi, SystemTest
from termihub_harness.release_feed import HTTP_BASE_ENV, ReleaseFeed
from termihub_harness.product_run.keyboard_shortcuts import CHORD_WINDOW_S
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

CHIP = "settings-changed-chip"
PAGE_RESET = "settings-page-reset"
#: The Undo toasts of the resets; ``showUndoToast`` gives each toast's Undo
#: button the toast's id plus ``-undo``.
PAGE_RESET_UNDO_TOAST = "settings-page-reset-undo-toast"
SETTING_RESET_UNDO_TOAST = "settings-reset-undo-toast"
PAGE_RESET_UNDO = f"{PAGE_RESET_UNDO_TOAST}-undo"
SETTING_RESET_UNDO = f"{SETTING_RESET_UNDO_TOAST}-undo"

#: The shortcut the chip test rebinds, and the unbound chord it records
#: (terminal-safe: it has modifiers), as ``test_terminal_leave_keys`` does.
SHORTCUT_ACTION = "focus-next-region-anywhere"
SHORTCUT_KEY = ("j", {"ctrl": True, "alt": True})
#: The chord this test records (unbound), as the row names it: macOS says
#: Option for Alt (#9144).
SHORTCUT_LABEL = "Ctrl+Option+J" if sys.platform == "darwin" else "Ctrl+Alt+J"


def chip_label(count: int) -> str:
    """The Changed chip's text for ``count`` changes (``SettingsSearch.tsx``)."""
    return f"Changed \u00b7 {count}"


class TestSettingsChangedFilter(SettingsUi, SystemTest):
    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        # No release at all: a check finds nothing newer, so the update popup,
        # which is not a toast, never covers a Reset button (#9240).
        feed = ReleaseFeed(releases={})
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

    # ── the Changed chip, Reset this page and Reset to default (#8922) ───────
    def _chip_count(self) -> int:
        """The count the Changed chip shows now ("Changed · N" -> N)."""
        self.wait(lambda: self.driver.exists(CHIP), what="the Changed chip")
        text = (self.driver.get_text(CHIP) or "").strip()
        prefix = chip_label(0)[:-1]
        assert text.startswith(prefix), f"unexpected Changed chip text {text!r}"
        return int(text[len(prefix) :])

    def _chip_reads(self, count: int) -> None:
        label = chip_label(count)
        self.wait(
            lambda: (self.driver.get_text(CHIP) or "").strip() == label,
            what=f"the Changed chip to read {label!r}",
        )

    def _combine_emoji(self) -> tuple[object, object]:
        """``combineEmoji`` in the settings region and in ``settings.json``."""
        key = SWITCH[2]
        return (
            self.projection_region_cache(SETTINGS_REGION).get(key),
            self.persisted_settings().get(key),
        )

    def _wait_combine_emoji(self, on: bool, what: str) -> None:
        """Wait until the region and the file both hold ``on`` (off = unset or False)."""

        def holds() -> bool:
            region, saved = self._combine_emoji()
            return (region is True) == on and (saved is True) == on

        self.wait(holds, what=what)

    def _rebind_shortcut(self) -> None:
        self._search("")
        self.open_settings_category("keyboard")
        keys = f"keybinding-keys-{SHORTCUT_ACTION}"
        self.wait(lambda: self.driver.exists(keys), what=f"the {SHORTCUT_ACTION} row")
        key, mods = SHORTCUT_KEY
        self.driver.click(f"keybinding-change-{SHORTCUT_ACTION}")
        time.sleep(0.2)
        self.driver.press_key(key, f"keybinding-binding-{SHORTCUT_ACTION}", **mods)
        time.sleep(CHORD_WINDOW_S)
        self.wait(
            lambda: self.driver.get_text(keys).strip() == SHORTCUT_LABEL,
            what=f"{SHORTCUT_ACTION} to read {SHORTCUT_LABEL}",
        )

    def _restore_defaults(self) -> None:
        """Put the shortcut and the switch back (best effort, never masks a failure)."""
        try:
            self.dismiss_modals()
            self._search("")
            self.open_settings_category("keyboard")
            reset = f"keybinding-reset-{SHORTCUT_ACTION}"
            if self.driver.exists(reset):
                self.driver.click(reset)
            category, switch, key, _ = SWITCH
            self.set_setting_toggle(category, switch, key=key, on=False)
        except Exception:  # noqa: BLE001 - cleanup must not mask the failure
            pass

    def test_changed_chip_page_reset_and_setting_reset_offer_undo(self):
        self.open_settings_tab()
        # Never reset the harness's seeded settings (#9240): resetting the update
        # check turns it back on. Count from whatever the chip reads on entry.
        base = self._chip_count()
        category, switch, switch_key, _ = SWITCH
        try:
            # One Terminal setting and one keyboard shortcut away from default.
            self.set_setting_toggle(category, switch, key=switch_key, on=True)
            self._rebind_shortcut()
            self._chip_reads(base + 2)

            # The chip turns the changed filter on and lists both: the setting
            # with its Reset to default, the shortcut as a shortcut result.
            self.driver.click(CHIP)
            self.wait(
                lambda: self.driver.get_attribute(CHIP, "aria-pressed") == "true",
                what="the Changed chip to be pressed",
            )
            self.wait(
                lambda: self.driver.exists(f"{switch}-reset")
                and self.driver.exists(f"settings-shortcut-result-{SHORTCUT_ACTION}"),
                what="the changed setting and the changed shortcut in the list",
            )
            self.delay4user(2, reason="the Changed chip lists the setting and the shortcut")
            self.driver.click(CHIP)
            self.wait(
                lambda: self.driver.get_attribute(CHIP, "aria-pressed") == "false",
                what="the Changed chip to be released",
            )

            # Reset this page: the Terminal setting goes back to its default in
            # settings.json, the shortcut (another page) stays changed.
            self.open_settings_category(category)
            self.wait(lambda: self.driver.exists(PAGE_RESET), what="Reset this page")
            assert "(1 changed)" in self.driver.get_text(PAGE_RESET)
            self.driver.click(PAGE_RESET)
            self._wait_combine_emoji(False, "Reset this page to save combineEmoji at default")
            self.wait(
                lambda: not self.driver.exists(PAGE_RESET),
                what="Reset this page to go once nothing on the page is changed",
            )
            self._chip_reads(base + 1)

            # Its Undo brings the setting back.
            self.wait(lambda: self.driver.exists(PAGE_RESET_UNDO), what="the page reset's Undo")
            self.driver.click(PAGE_RESET_UNDO)
            self._wait_combine_emoji(True, "the page reset's Undo to save combineEmoji again")
            self._chip_reads(base + 2)
            self.delay4user(2, reason="Undo brought the page's setting back")

            # A field's Reset to default keeps the focus on the field's control
            # (the reset button goes away) and offers its own Undo.
            reset = f"{switch}-reset"
            self.wait(lambda: self.driver.exists(reset), what=f"the {reset} button")
            self.driver.click(reset)
            self._wait_combine_emoji(False, "Reset to default to save combineEmoji at default")
            self.wait(
                lambda: self.driver.get_focused() == switch,
                what=f"the focus on {switch} after its reset",
            )
            self.wait(lambda: self.driver.exists(SETTING_RESET_UNDO), what="the reset's Undo")
            self.driver.click(SETTING_RESET_UNDO)
            self._wait_combine_emoji(True, "the reset's Undo to save combineEmoji again")
            self.delay4user(2, reason="Undo brought the setting back")
        finally:
            self._restore_defaults()
