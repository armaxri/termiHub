"""The preference rows on Settings → Import & migration, in the real app (#8949).

#8914 added three rows under **Between termiHub installs**: settings only,
keyboard shortcuts and themes. Vitest proves each row hands the right preset to
the shared dialogs and hooks (``PreferenceFileSettings.test.tsx``,
``PreferenceFileSettings.shared.test.tsx``, the ``defaultChoices`` preset test).
What it cannot show is the user's path through the real app: the native file
dialogs, the files the backend writes and reads, and the settings that change.

Every native dialog is stubbed with ``driver.stub_native_dialog`` (#4122), and
every file the app reads or writes lives in a fresh temp directory. Marked
``integration`` (needs the built test-bridge app).
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

import pytest

from termihub_harness import (
    SETTINGS_REGION,
    ConnectionsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.ui.theme import ThemeUi

pytestmark = [pytest.mark.integration]

#: Every backup section but Settings (``app/src-tauri/src/backup/sections.rs``).
_OTHER_SECTIONS = (
    "connections",
    "namedCredentials",
    "workspaces",
    "automations",
    "macros",
    "workflows",
    "schedules",
    "tunnels",
    "embeddedServers",
    "wolDevices",
    "httpMonitors",
    "networkToolHistory",
    "httpMonitorHistory",
    "fileBrowserBookmarks",
    "sshKnownHosts",
    "rdpKnownHosts",
)

#: The shortcut the files carry: bind an action that ships unbound to a real
#: combo no other action holds, spelled the way the export writes it
#: (``serializeCombo``: Ctrl, Shift, Alt, Cmd, key). Unbinding an action that
#: already ships unbound changes nothing, so the Keyboard page would have
#: nothing to reset and the import nothing to apply (#9241).
_SHORTCUT = {"action": "toggle-macro-recording", "key": "Ctrl+Shift+Alt+F9"}

#: The theme the settings backup keeps vs. the one picked afterwards.
_BACKED_UP_THEME = "light"
_CHANGED_THEME = "dark"


def _scratch(name: str) -> Path:
    """A path ``name`` in a fresh temp directory."""
    return Path(tempfile.mkdtemp(prefix="thub-prefs-")) / name


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


class TestImportMigrationPreferences(
    ThemeUi, ConnectionsUi, SidebarUi, SettingsUi, TabsUi, SystemTest
):
    """Settings only, keyboard shortcuts and themes through their import rows."""

    # ── Helpers ──────────────────────────────────────────────────────────────
    def _open_import_page(self, testid: str) -> None:
        """Open Settings → Import & migration and wait for ``testid``."""
        self.open_settings_category("import")
        self.wait(lambda: self.driver.exists(testid), what=f"the {testid!r} button")

    def _checked(self, testid: str) -> bool:
        return self.driver.get_attribute(testid, "aria-checked") == "true"

    def _ticked_others(self, prefix: str) -> list[str]:
        """The non-Settings sections whose ``prefix<id>`` checkbox is ticked."""
        return [
            s
            for s in _OTHER_SECTIONS
            if self.driver.exists(f"{prefix}{s}") and self._checked(f"{prefix}{s}")
        ]

    def _overrides(self) -> list[dict[str, Any]]:
        return self.persisted_settings().get("keybindingOverrides") or []

    def _confirm_shortcut_import(self, source: Path) -> None:
        """Wait for the shortcut preview of ``source``, Import, and wait for the save."""
        self.wait(
            lambda: self.driver.exists("confirm-keybinding-import-dialog"),
            what=f"the shortcut import preview of {source.name}",
        )
        self.driver.click("confirm-keybinding-import-confirm")
        self.wait(
            lambda: _SHORTCUT in self._overrides(),
            what="the imported shortcut to be saved",
        )

    def _reset_shortcuts(self) -> None:
        """Settings → Keyboard → Reset this page, and wait until it is saved.

        The page reset puts the changed shortcuts back to the built-in ones in
        one edit and offers an Undo toast instead of a confirmation (#8985); the
        toast is left to time out.
        """
        self.open_settings_category("keyboard")
        self.wait(
            lambda: self.driver.exists("settings-page-reset"),
            what="the Keyboard page's Reset this page button",
        )
        self.driver.click("settings-page-reset")
        self.wait(
            lambda: not self._overrides(), what="the custom shortcuts to be reset"
        )

    # ── Settings only ────────────────────────────────────────────────────────
    def test_export_and_import_settings_tick_only_the_settings(self):
        """ "Export settings…" backs up only Settings; "Import settings…" ticks only it.

        With a connection present, the Back up dialog opened from the row starts
        with only Settings ticked and the credentials off. The harness saves it
        without a passphrase to a stubbed Save path and checks the file holds
        the Settings section alone. It then switches the theme, opens the file
        through "Import settings…" and a stubbed Open pick, and checks that the
        preview ticks Settings and nothing else. The dialog is closed without
        restoring.
        """
        self.close_all_tabs()
        self.create_local_connection(unique_name("prefs-conn"))
        self.set_theme(_BACKED_UP_THEME)

        self._open_import_page("import-migration-settings-export-btn")
        self.driver.click("import-migration-settings-export-btn")
        self.wait(
            lambda: self.driver.exists("backup-export-section-settings"),
            what="the backup sections to load",
        )
        assert self.driver.exists("backup-export-section-connections"), (
            "the connection made above is not offered for backup"
        )
        assert self._checked("backup-export-section-settings"), "Settings is not ticked"
        ticked = self._ticked_others("backup-export-section-")
        assert not ticked, f"sections other than Settings start ticked: {ticked}"
        if self.driver.exists("backup-export-credentials"):
            assert not self._checked("backup-export-credentials"), (
                "the credentials start on"
            )

        self.driver.click("backup-export-next")
        self.wait(
            lambda: self.driver.exists("backup-export-plain"),
            what="the backup passphrase step",
        )
        # The settings export starts without a passphrase (#8987): clicking the
        # box would untick it, so only check it is ticked and its warning shows.
        assert self._checked("backup-export-plain"), (
            "Save without a passphrase does not start ticked for the settings export"
        )
        self.wait(
            lambda: self.driver.exists("backup-export-plain-warning"),
            what="the export to be saved without a passphrase",
        )
        target = _scratch("termihub-settings.json")
        self.driver.stub_native_dialog("save", target)
        self.driver.click("backup-export-submit")
        self.wait(
            lambda: target.exists() and target.stat().st_size > 0,
            what=f"the settings backup to be written to {target}",
        )
        self.wait(
            lambda: not self.driver.exists("backup-export-title"),
            what="the backup dialog to close after saving",
        )

        doc = _read_json(target)
        assert doc.get("format") == "termihub-backup", (
            f"not a backup file: {doc.get('format')!r}"
        )
        assert doc.get("encrypted") is False, (
            "the backup is sealed despite no passphrase"
        )
        contents = doc.get("contents") or {}
        ids = [s.get("id") for s in contents.get("sections", [])]
        assert ids == ["settings"], f"the settings backup holds {ids}"
        assert not contents.get("credentials"), (
            "the settings backup carries credentials"
        )

        # Change what the file holds, so the preview has something to bring back.
        self.set_theme(_CHANGED_THEME)

        self._open_import_page("import-migration-settings-import-btn")
        self.driver.click("import-migration-settings-import-btn")
        self.wait(
            lambda: self.driver.exists("backup-restore-choose-file"),
            what="the restore dialog",
        )
        self.driver.stub_native_dialog("open", target)
        self.driver.click("backup-restore-choose-file")
        self.wait(
            lambda: self.driver.get_text("backup-restore-file-name") == target.name,
            what="the picked settings backup to be read",
        )
        header = self.driver.get_text("backup-restore-header") or ""
        assert "· not encrypted" in header, (
            f"the backup is not read as plain: {header!r}"
        )
        self.driver.click("backup-restore-preview")
        self.wait(
            lambda: self.driver.exists("backup-restore-preview-panel"),
            what="the restore preview",
        )
        # Settings can only be replaced; the row's preset ticks it on purpose (#8914).
        assert self._checked("backup-restore-include-settings"), (
            "Settings is not ticked"
        )
        ticked = self._ticked_others("backup-restore-include-")
        assert not ticked, f"sections other than Settings are ticked: {ticked}"
        if self.driver.exists("backup-restore-include-credentials"):
            assert not self._checked("backup-restore-include-credentials"), (
                "the credentials are ticked"
            )

        self.driver.press_key("Escape")
        self.wait(
            lambda: not self.driver.exists("backup-restore-title"),
            what="the restore dialog to close",
        )
        assert (
            self.projection_region_cache(SETTINGS_REGION).get("theme") == _CHANGED_THEME
        ), "closing the preview restored the settings"

    # ── Keyboard shortcuts ───────────────────────────────────────────────────
    def test_both_shortcut_entry_points_read_and_write_the_same_file(self):
        """The row and Settings → Keyboard read and write one shortcuts file.

        The harness imports a hand-written shortcuts file through the row's
        "Import shortcuts…", exports through the row's "Export shortcuts…" to a
        stubbed Save path, and checks the file holds that shortcut. After
        resetting the shortcuts it imports the exported file through Settings →
        Keyboard → Import shortcuts, and the shortcut is back.
        """
        self.close_all_tabs()
        source = _scratch("hand-written-shortcuts.json")
        source.write_text(
            json.dumps({"version": 1, "bindings": [_SHORTCUT]}), encoding="utf-8"
        )
        try:
            self._open_import_page("import-migration-shortcuts-import-btn")
            self.driver.stub_native_dialog("open", source)
            self.driver.click("import-migration-shortcuts-import-btn")
            self._confirm_shortcut_import(source)

            exported = _scratch("termihub-keyboard-shortcuts.json")
            self._open_import_page("import-migration-shortcuts-export-btn")
            self.driver.stub_native_dialog("save", exported)
            self.driver.click("import-migration-shortcuts-export-btn")
            self.wait(
                lambda: exported.exists() and exported.stat().st_size > 0,
                what=f"the shortcuts to be exported to {exported}",
            )
            doc = _read_json(exported)
            assert doc.get("version") == 1, (
                f"unexpected shortcuts file version: {doc!r}"
            )
            assert doc.get("platform"), f"the export names no platform: {doc!r}"
            assert doc.get("bindings") == [_SHORTCUT], (
                f"the export holds {doc.get('bindings')!r}"
            )

            self._reset_shortcuts()

            self.open_settings_category("keyboard")
            self.wait(
                lambda: self.driver.exists("keyboard-settings-import-json"),
                what="the Keyboard Import shortcuts button",
            )
            self.driver.stub_native_dialog("open", exported)
            self.driver.click("keyboard-settings-import-json")
            self._confirm_shortcut_import(exported)
        finally:
            if self._overrides():
                self._reset_shortcuts()

    # ── Themes ───────────────────────────────────────────────────────────────
    def test_import_theme_from_the_row_makes_it_active(self):
        """A theme file imported through the row is added and used at once.

        The harness writes a theme file, picks it through the row's "Import
        theme…" with a stubbed Open dialog, and checks that the theme is saved
        among the custom themes and selected, and that the row's Export theme is
        now available. The theme is deleted afterwards.
        """
        self.close_all_tabs()
        name = unique_name("Imported prefs theme")
        source = _scratch("imported-theme.json")
        source.write_text(
            json.dumps(
                {
                    "name": name,
                    "baseTheme": "light",
                    "colorScheme": "light",
                    "colors": {},
                }
            ),
            encoding="utf-8",
        )

        self._open_import_page("import-migration-themes-import-btn")
        self.driver.stub_native_dialog("open", source)
        self.driver.click("import-migration-themes-import-btn")

        def imported() -> dict[str, Any] | None:
            themes = self.persisted_settings().get("customThemes") or []
            return next((t for t in themes if t.get("name") == name), None)

        theme = self.wait(imported, what=f"the theme {name!r} to be saved")
        try:
            self.wait(
                lambda: self.current_theme() == f"custom:{theme['id']}",
                what=f"the imported theme {name!r} to become active",
            )
            assert self.persisted_settings().get("theme") == f"custom:{theme['id']}"
            self.wait(
                lambda: not self.driver.exists("import-migration-themes-needs-custom"),
                what="the row to stop asking for a custom theme",
            )
            disabled = self.driver.get_attribute(
                "import-migration-themes-export-btn", "disabled"
            )
            assert disabled is None, f"Export theme is still off: {disabled!r}"
        finally:
            self.delete_active_custom_theme()
