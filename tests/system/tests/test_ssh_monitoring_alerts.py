"""Background-host alerts and the Settings ▸ Monitoring thresholds (#9205, #9206, #9209).

Drives the real app against the harness SSH fixture (the ssh-password container
on 2201, or the native sshd where ``TERMIHUB_SYSTEM_SSH_TARGET=native``), the
same hosts :mod:`test_ssh_monitoring` uses:

* Two monitored SSH sessions are open. Lowering **Warn at** / **Critical at**
  until the hosts read critical raises the ``host-alert`` toast (with its
  ``host-alert-show`` action), keeps it under the notification bell and shows
  the ``monitoring-attention`` status-bar chip for the host in the background.
* **Alert when a host needs a look** off hides that chip.
* The Disk chip names the filesystem it covers: ``Disk (/)``.
* A new session's monitor starts at the **Refresh every** default.

A host only alerts when it is not in front, and once per episode, so the
thresholds are lowered only after both sessions run: with Settings in front
both hosts are in the background.
"""

from __future__ import annotations

import re
from typing import Any, Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    MonitoringUi,
    PasswordPromptUi,
    SETTINGS_REGION,
    SettingsUi,
    SidebarUi,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = pytest.mark.integration

#: Projection region of the monitoring domain (twin of ``SYSTEM_MONITORS_REGION``
#: in ``app/src/store/systemMonitorBridge.ts``); monitors live at
#: ``monitors[<terminal session id>]``.
SYSTEM_MONITORS_REGION = "system-monitors"
#: The Settings category that holds the monitoring fields.
CATEGORY = "monitoring"

#: ``DefaultNumberInput`` puts ``<testid>-input`` on its text field.
WARN_INPUT = "settings-monitoring-warn-percent-input"
CRITICAL_INPUT = "settings-monitoring-critical-percent-input"
INTERVAL_SELECT = "settings-monitoring-interval"
ALERTS_TOGGLE = "toggle-monitoring-host-alerts"

#: Built-in scale (``DEFAULT_MONITORING_*_PERCENT`` in ``monitoringSeverity.ts``).
DEFAULT_WARN = 90
DEFAULT_CRITICAL = 95
#: ``DEFAULT_MONITORING_INTERVAL_MS`` in ``app/src/types/monitoring.ts``.
DEFAULT_INTERVAL_MS = 2000
#: A "Refresh every" choice other than the default.
CHOSEN_INTERVAL_MS = 5000

#: Low enough that any real host's disk or memory reads critical. Critical is
#: raised to Warn at when below it, so both are lowered.
LOW_WARN = 1
LOW_CRITICAL = 2

#: The alert copy (``hostAlert.disk`` / ``.memory`` / ``.swap`` in the catalog).
ALERT_TEXT = re.compile(r"(disk \d+% full|memory \d+% used|swap \d+% used)")
#: The chip copy (``hostAlert.chip.one`` / ``.other``).
CHIP_TEXT = re.compile(r"\d+ hosts? needs? a look")

#: A host must stay critical for three samples (``HOST_ALERT_SUSTAINED_SAMPLES``)
#: at the 2 s default refresh before it alerts, after the settings reach it.
ALERT_TIMEOUT = 60.0


@pytest.mark.usefixtures("ssh_fixtures")
@pytest.mark.native_sshd
class TestSshMonitoringAlerts(
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SshUi,
    MonitoringUi,
    SettingsUi,
    SystemTest,
):
    @pytest.fixture(autouse=True)
    def _restore_settings(self):
        self.close_all_tabs()
        yield
        # Global state: put every monitoring setting back to its default so
        # later suites see the built-in scale, alerts on and a 2 s refresh.
        self.driver.close_menus()
        self._set_percent(WARN_INPUT, "monitoringWarnPercent", DEFAULT_WARN, DEFAULT_WARN)
        self._set_percent(
            CRITICAL_INPUT, "monitoringCriticalPercent", DEFAULT_CRITICAL, DEFAULT_CRITICAL
        )
        self.set_setting_toggle(CATEGORY, ALERTS_TOGGLE, key="monitoringHostAlerts", on=True)
        self.select_setting(
            CATEGORY,
            INTERVAL_SELECT,
            str(DEFAULT_INTERVAL_MS),
            key="monitoringIntervalMs",
            expected=DEFAULT_INTERVAL_MS,
        )
        self.close_all_tabs()

    def test_background_host_alerts_and_thresholds(self):
        background = unique_name("ssh-alert-bg")
        front = unique_name("ssh-alert-front")
        self.connect_ssh_password(background)
        self.wait_for_monitoring_stats()
        self.switch_to_connections_sidebar()
        self.connect_ssh_password(front)
        background_key = self._session_key(background)
        front_key = self._session_key(front)
        assert background_key != front_key, "the two sessions share one monitor key"
        self.wait(lambda: self._live_monitor(background_key), what="the background monitor")
        self.wait(lambda: self._live_monitor(front_key), what="the front monitor")

        # The Disk chip names the filesystem it covers (#9209). Remote hosts
        # report `df -Pk /`, so it is the root filesystem.
        self.switch_to_tab(self.tab_id_of(front))
        self.wait_for_monitoring_stats()
        disk_name = self.wait(
            lambda: self.driver.get_attribute("monitoring-disk", "aria-label"),
            what="the Disk chip's accessible name",
        )
        assert "Disk (/)" in disk_name, f"the Disk chip does not name its mount: {disk_name!r}"

        # Lower the scale until the hosts read critical (#9205): with Settings in
        # front both hosts are in the background, so both alert (#9206).
        self._set_percent(WARN_INPUT, "monitoringWarnPercent", LOW_WARN, DEFAULT_WARN)
        self._set_percent(CRITICAL_INPUT, "monitoringCriticalPercent", LOW_CRITICAL, DEFAULT_CRITICAL)

        toast_text = self.wait(
            lambda: self._text_if_exists("host-alert"),
            timeout=ALERT_TIMEOUT,
            what="the host-alert toast",
        )
        alert = ALERT_TEXT.search(toast_text)
        assert alert, f"the host-alert toast does not name a critical reading: {toast_text!r}"
        assert self.driver.exists("host-alert-show"), "the host-alert toast has no Show action"

        # The notification bell keeps the alert (#6904).
        self.driver.click("notification-bell")
        history = self.wait(
            lambda: self._text_if_exists("notification-history"),
            what="the Recent notifications dialog",
        )
        assert alert.group(0) in history, (
            f"the bell's history does not hold the host alert {alert.group(0)!r}: {history!r}"
        )
        self.driver.press_key("Escape", "notification-history")
        self.wait(
            lambda: not self.driver.exists("notification-history"),
            what="the Recent notifications dialog to close",
        )

        # Back on the front session, the background host still needs a look.
        self.switch_to_tab(self.tab_id_of(front))
        chip = self.wait(
            lambda: self._text_if_exists("monitoring-attention"),
            timeout=ALERT_TIMEOUT,
            what="the monitoring-attention chip",
        )
        assert CHIP_TEXT.search(chip), f"unexpected monitoring-attention text: {chip!r}"

        # Alerts off: the chip goes (#9206).
        self.set_setting_toggle(CATEGORY, ALERTS_TOGGLE, key="monitoringHostAlerts", on=False)
        self.switch_to_tab(self.tab_id_of(front))
        self.wait(
            lambda: not self.driver.exists("monitoring-attention"),
            what="the monitoring-attention chip to go with alerts off",
        )

        # A new session starts at the "Refresh every" default (#9209).
        front_interval = (self._live_monitor(front_key) or {}).get("intervalMs")
        self.select_setting(
            CATEGORY,
            INTERVAL_SELECT,
            str(CHOSEN_INTERVAL_MS),
            key="monitoringIntervalMs",
            expected=CHOSEN_INTERVAL_MS,
        )
        fresh = unique_name("ssh-alert-refresh")
        self.switch_to_connections_sidebar()
        self.connect_ssh_password(fresh)
        fresh_key = self._session_key(fresh)
        monitor = self.wait(lambda: self._live_monitor(fresh_key), what="the new session's monitor")
        assert monitor.get("intervalMs") == CHOSEN_INTERVAL_MS, (
            f"a new monitor started at {monitor.get('intervalMs')} ms, "
            f"not the Refresh every default {CHOSEN_INTERVAL_MS} ms"
        )
        # The session opened earlier keeps the interval it started with.
        earlier = self._live_monitor(front_key) or {}
        assert earlier.get("intervalMs") == front_interval, (
            f"an open monitor changed its refresh to {earlier.get('intervalMs')} ms"
        )

    # ── helpers ────────────────────────────────────────────────────────────────
    def _session_key(self, name: str) -> str:
        """The monitor key of tab ``name``: its terminal session id."""
        return self.wait(
            lambda: (self.find_tab(name) or {}).get("sessionId"),
            what=f"the {name!r} tab's session id",
        )

    def _live_monitor(self, key: str) -> Optional[dict[str, Any]]:
        """The monitor entry for ``key`` once it is live (has a backend session)."""
        monitors = self.projection_region_cache(SYSTEM_MONITORS_REGION).get("monitors")
        entry = monitors.get(key) if isinstance(monitors, dict) else None
        return entry if isinstance(entry, dict) and entry.get("monitorSessionId") else None

    def _text_if_exists(self, test_id: str) -> Optional[str]:
        """The text of ``test_id``, or ``None`` while it is absent."""
        if not self.driver.exists(test_id):
            return None
        return self.driver.get_text(test_id) or None

    def _set_percent(self, input_id: str, key: str, value: int, default: int) -> None:
        """Type ``value`` into a Settings ▸ Monitoring percent field and wait until saved.

        The field commits after a short pause; the built-in value is stored as
        unset, so the region and ``settings.json`` then hold no key.
        """
        expected = None if value == default else value
        self.open_settings_category(CATEGORY)
        self.wait(lambda: self.driver.exists(input_id), what=f"the {input_id} field")
        self.driver.type(input_id, str(value))
        self.wait(
            lambda: self.projection_region_cache(SETTINGS_REGION).get(key) == expected,
            what=f"{key}={expected!r} in the settings region",
        )
        self.wait(
            lambda: self.persisted_settings().get(key) == expected,
            what=f"{key}={expected!r} saved to settings.json",
        )
