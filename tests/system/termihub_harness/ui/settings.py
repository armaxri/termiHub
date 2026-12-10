"""Settings-editor helpers (issue #831).

``SettingsUi`` opens the Settings tab, navigates its category nav, and toggles
experimental features. ``enable_experimental_features`` returns to the
Connections view afterward, so suites also mix in
:class:`~termihub_harness.ui.SidebarUi`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .base import HarnessMixin

#: Projection region id for the settings domain (region-authoritative since #2227;
#: twin of the frontend ``SETTINGS_REGION`` const). Its cache is the persisted
#: ``AppSettings`` document one-to-one, so its fields are read directly — the old
#: ``get_state("settings.…")`` path no longer resolves (``appStore`` has no
#: ``settings`` slice).
SETTINGS_REGION = "settings"

#: Present once the Settings panel has mounted (see ``open_settings_tab``).
SETTINGS_PANEL_PROBE = "settings-nav-general"

#: Settings > Sessions > Startup: "Restore Last Session on Startup".
RESTORE_MODE_CATEGORY = "sessions"
RESTORE_MODE_SELECT = "settings-restore-last-session-mode"
#: Settings > Safety prompts: "Ask before closing a live session".
CLOSE_CONFIRM_CATEGORY = "safety-prompts"
CLOSE_CONFIRM_SELECT = "settings-close-live-session-confirm"


class SettingsUi(HarnessMixin):
    """Open the Settings tab, navigate categories, and toggle experimental flags."""

    if TYPE_CHECKING:  # borrowed from SidebarUi, with which suites combine this
        def switch_to_connections_sidebar(self) -> None: ...

        # supplied by SystemTest
        @property
        def config_dir(self) -> Path: ...

    def open_settings_tab(self) -> None:
        """Open the Settings editor tab from the activity-bar gear menu.

        Returns once the Settings panel has mounted its category nav, so a
        caller can click ``settings-nav-<category>`` at once. Returning right
        after the menu click raced the mount on every OS (#5167, TST-004).
        ``settings-nav-general`` is the probe because the connection editor
        reuses ``SettingsNav`` but has no ``general`` category.
        """
        self.driver.click("activity-bar-settings")
        self.wait(
            lambda: self.driver.exists("settings-menu-open"), what="the settings menu"
        )
        self.driver.click("settings-menu-open")
        self.wait(
            lambda: self.driver.exists(SETTINGS_PANEL_PROBE), what="the settings panel to mount"
        )

    def enable_experimental_features(self) -> None:
        """Turn on experimental features (reveals Workflows, remote agents, RDP/VNC)."""
        if self._experimental_enabled():
            return
        self.open_settings_category("general")
        self.wait(
            lambda: self.driver.exists("settings-experimental-features"),
            what="the experimental-features toggle",
        )
        self.driver.click("settings-experimental-features")
        self.wait(self._experimental_enabled, what="experimental features to enable")
        self.switch_to_connections_sidebar()

    def _experimental_enabled(self) -> bool:
        # Region-authoritative (#2227): read the flag from the projected `settings`
        # document. It is absent until first set, so a missing key reads as "off"
        # (the region cache always returns a dict, so no BridgeError to catch).
        return bool(
            self.projection_region_cache(SETTINGS_REGION).get("experimentalFeaturesEnabled")
        )

    def open_settings_category(self, category: str) -> None:
        """Open Settings and select a category nav item (e.g. ``external-files``).

        Only the active category's fields are mounted, so a setting like
        ``toggle-power-monitoring`` (under *monitoring*, #5775) must be navigated to.
        """
        self.open_settings_tab()
        nav = f"settings-nav-{category}"
        self.wait(lambda: self.driver.exists(nav), what=f"the {category} settings nav")
        self.click_settings_nav(category)

    def click_settings_nav(self, category: str) -> None:
        """Select ``category`` in the nav the way a user would reach it.

        A folded group is opened first (#5561). In the narrow, icon-only strip
        the categories that do not fit sit in the trailing "More" menu
        (#6389): their tab stays in the DOM, hidden, marked
        ``data-nav-overflow``, so open More and pick the category there.
        """
        nav = f"settings-nav-{category}"
        if self.driver.get_attribute(nav, "data-nav-overflow") == "true":
            item = f"settings-more-category-{category}"
            self.driver.click("settings-more-categories")
            self.wait(lambda: self.driver.exists(item), what="the More categories menu")
            self.driver.click(item)
            return
        self.reveal_settings_nav(category)
        self.driver.click(nav)

    def reveal_settings_nav(self, category: str) -> None:
        """Open the folded nav group (e.g. *Advanced*) that holds ``category`` (#5561).

        Rare categories sit in a group that starts folded. Its items stay in the
        DOM (so ``exists`` is true) but are hidden, so click the group heading
        first, the way a user would, and wait until the item shows.
        """
        nav = f"settings-nav-{category}"
        if self.driver.get_attribute(nav, "data-group-collapsed") != "true":
            return
        group = self.driver.get_attribute(nav, "data-nav-group")
        self.driver.click(f"settings-navgroup-{group}-toggle")
        self.wait(
            lambda: self.driver.get_attribute(nav, "data-group-collapsed") != "true",
            what=f"the {group} settings nav group to open",
        )

    def open_import_migration_action(self, testid: str) -> None:
        """Click one action on Settings → Import & Migration (#5195).

        That page is the single home for the one-time imports and exports (JSON
        import/export, ``~/.ssh/config``, CSV inventory, MobaXterm); the gear menu
        and the Connections sidebar no longer carry them.
        """
        self.open_settings_category("import")
        self.wait(lambda: self.driver.exists(testid), what=f"the {testid!r} action")
        self.driver.click(testid)

    # ── Settings → Plugins → Add a plugin (#6678, #6982) ───────────────────────
    def open_plugin_index_url_field(self) -> None:
        """Show the custom plugin index URL field (``plugin-catalog-url``).

        Since #6678 the field sits behind the *Use a different plugin index*
        disclosure. Idempotent: an already-expanded disclosure is not clicked
        (a click would fold it again). Call it on Settings → Plugins.
        """
        toggle = "plugin-catalog-url-disclosure"
        self.wait(lambda: self.driver.exists(toggle), what="the plugin index disclosure")
        if self.driver.get_attribute(toggle, "aria-expanded") != "true":
            self.driver.click(toggle)
        self.wait(
            lambda: self.driver.exists("plugin-catalog-url"), what="the plugin index URL field"
        )

    def open_plugin_url_install(self) -> None:
        """Open *Add a plugin ▸ From URL…* so ``plugin-url-install-url`` mounts.

        Since #6678 the Install from URL form only mounts after its route button
        is pressed. Idempotent like :meth:`open_plugin_index_url_field`. Call it
        on Settings → Plugins.
        """
        toggle = "plugin-url-install-toggle"
        self.wait(lambda: self.driver.exists(toggle), what="the From URL… route")
        if self.driver.get_attribute(toggle, "aria-expanded") != "true":
            self.driver.click(toggle)
        self.wait(
            lambda: self.driver.exists("plugin-url-install-url"), what="Install from URL"
        )

    # ── persisted settings (settings.json) ─────────────────────────────────────
    def persisted_settings(self) -> dict[str, Any]:
        """The on-disk ``settings.json`` document (``{}`` if absent/unreadable)."""
        path = self.config_dir / "settings.json"
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return loaded if isinstance(loaded, dict) else {}

    def write_settings_file(self, **fields: Any) -> None:
        """Merge ``fields`` into the on-disk ``settings.json``.

        Run it while the app is down (a ``restart_app`` ``between`` hook): a
        running app would overwrite the file on its next save. Read-modify-write,
        so settings the app already persisted are kept.
        """
        data = self.persisted_settings()
        data.setdefault("version", "1")
        data.update(fields)
        (self.config_dir / "settings.json").write_text(json.dumps(data, indent=2), encoding="utf-8")

    def select_setting(
        self, category: str, test_id: str, value: str, *, key: str, expected: Any
    ) -> None:
        """Change a Settings select like a user does and wait until it is saved.

        A ``settings.patch`` intent only edits the in-memory settings region; it
        never reaches ``settings.json`` (#4017). The Settings editor's
        ``updateSettings`` path persists, debounced ~300 ms, so this waits for
        both the region and the file to hold ``expected`` for ``key`` (``None``
        = the key is unset, e.g. a "platform default" choice).
        """
        self.open_settings_category(category)
        self.wait(lambda: self.driver.exists(test_id), what=f"the {test_id} select")
        self.driver.select(test_id, value)
        self.wait(
            lambda: self.projection_region_cache(SETTINGS_REGION).get(key) == expected,
            what=f"{key}={expected!r} in the settings region",
        )
        self.wait(
            lambda: self.persisted_settings().get(key) == expected,
            what=f"{key}={expected!r} saved to settings.json",
        )

    def save_restore_last_session_mode(self, mode: str) -> None:
        """Choose "Restore Last Session on Startup" in Settings, saved to disk.

        Not a ``settings.patch`` of the live region: that never reaches
        ``settings.json`` (#4017), and the next layout write (a sidebar switch,
        #7143) builds on the saved document and puts the saved mode back (#7274).
        """
        self.select_setting(
            RESTORE_MODE_CATEGORY,
            RESTORE_MODE_SELECT,
            mode,
            key="restoreLastSessionMode",
            expected=mode,
        )

    def save_close_live_session_confirm(self, choice: str) -> None:
        """Choose "Ask before closing a live session" in Settings, saved to disk.

        Saved like :meth:`save_restore_last_session_mode`, so a later layout
        write cannot put the saved choice back (#7274).
        """
        self.select_setting(
            CLOSE_CONFIRM_CATEGORY,
            CLOSE_CONFIRM_SELECT,
            choice,
            key="closeLiveSessionConfirm",
            expected=choice,
        )

    def set_setting_toggle(self, category: str, test_id: str, *, key: str, on: bool) -> None:
        """Switch a Settings toggle to ``on`` like a user does and wait until it is saved.

        Idempotent: a toggle already in that state is not clicked (a click would
        turn it back). Waits for the settings region and ``settings.json`` to hold
        the value, so a click that was lost or overwritten by an earlier save still
        in flight fails here, naming the switch, instead of as a later step that
        silently finds the feature off (product run 2026-11-28, imported-program).
        """
        self.open_settings_category(category)
        self.wait(lambda: self.driver.exists(test_id), what=f"the {test_id} toggle")

        def saved() -> bool:
            return self.projection_region_cache(SETTINGS_REGION).get(key) is on

        if not saved():
            self.driver.click(test_id)
        self.wait(saved, what=f"{key}={on!r} in the settings region")
        self.wait(
            lambda: self.persisted_settings().get(key) is on,
            what=f"{key}={on!r} saved to settings.json",
        )
