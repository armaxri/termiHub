import { useState } from "react";
import { registeredDefaultState } from "./settingDefaultRules";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Select, Toggle, type SelectOption } from "@/components/ui";
import {
  DEFAULT_MONITORING_CRITICAL_PERCENT,
  DEFAULT_MONITORING_WARN_PERCENT,
  MAX_MONITORING_PERCENT,
  MIN_MONITORING_PERCENT,
  resolveSeverityThresholds,
} from "@/components/StatusBar/monitoringSeverity";
import { formatRefreshInterval } from "@/components/StatusBar/MonitoringRefreshSubmenu";
import { MONITORING_INTERVAL_OPTIONS, resolveMonitoringIntervalMs } from "@/types/monitoring";
import { DefaultNumberInput } from "./DefaultNumberInput";
import { SettingsField } from "./SettingsField";
import { settingAnchor } from "./settingsAnchors";

/** The host menu's Refresh options, for the "Refresh every" select (#9209). */
const REFRESH_OPTIONS: SelectOption[] = MONITORING_INTERVAL_OPTIONS.map((ms) => ({
  value: String(ms),
  label: formatRefreshInterval(ms),
}));

/**
 * How host readings are judged and refreshed: the one severity scale the
 * status bar, the host menu and its legend share (#9205), the refresh interval
 * new monitors start at (#9209) and background-host alerts (#9206).
 */
export function MonitoringReadingsFields() {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const [warnError, setWarnError] = useState<string | undefined>();
  const [criticalError, setCriticalError] = useState<string | undefined>();
  const thresholds = resolveSeverityThresholds(settings);

  return (
    <>
      <SettingsField
        anchor={settingAnchor("monitoringWarnPercent")}
        label="Warn at"
        hint="Usage at which CPU, memory, disk and swap turn amber in the status bar and the host menu."
        error={warnError}
        defaultState={registeredDefaultState("monitoringWarnPercent", settings, () =>
          updateSettingsWith((s) => ({ ...s, monitoringWarnPercent: undefined }))
        )}
      >
        <DefaultNumberInput
          min={MIN_MONITORING_PERCENT}
          max={MAX_MONITORING_PERCENT}
          unit="%"
          value={settings.monitoringWarnPercent}
          defaultValue={DEFAULT_MONITORING_WARN_PERCENT}
          onChange={(v) => updateSettingsWith((s) => ({ ...s, monitoringWarnPercent: v }))}
          onErrorChange={setWarnError}
          data-testid="settings-monitoring-warn-percent"
        />
      </SettingsField>

      <SettingsField
        anchor={settingAnchor("monitoringCriticalPercent")}
        label="Critical at"
        hint={
          (settings.monitoringCriticalPercent ?? DEFAULT_MONITORING_CRITICAL_PERCENT) <
          thresholds.warning
            ? `Usage at which readings turn red. Below Warn at, so red starts at ${thresholds.critical}%.`
            : "Usage at which readings turn red. Memory, disk or swap that stays there in a background tab alerts."
        }
        hintTestId="settings-monitoring-critical-percent-hint"
        error={criticalError}
        defaultState={registeredDefaultState("monitoringCriticalPercent", settings, () =>
          updateSettingsWith((s) => ({ ...s, monitoringCriticalPercent: undefined }))
        )}
      >
        <DefaultNumberInput
          min={MIN_MONITORING_PERCENT}
          max={MAX_MONITORING_PERCENT}
          unit="%"
          value={settings.monitoringCriticalPercent}
          defaultValue={DEFAULT_MONITORING_CRITICAL_PERCENT}
          onChange={(v) => updateSettingsWith((s) => ({ ...s, monitoringCriticalPercent: v }))}
          onErrorChange={setCriticalError}
          data-testid="settings-monitoring-critical-percent"
        />
      </SettingsField>

      <SettingsField
        anchor={settingAnchor("monitoringIntervalMs")}
        label="Refresh every"
        hint="How often a new host monitor reads its numbers. The host menu changes it per session."
        defaultState={registeredDefaultState(
          "monitoringIntervalMs",
          settings,
          () => updateSettingsWith((s) => ({ ...s, monitoringIntervalMs: undefined })),
          { options: REFRESH_OPTIONS }
        )}
      >
        <Select
          data-testid="settings-monitoring-interval"
          value={String(resolveMonitoringIntervalMs(settings.monitoringIntervalMs))}
          onChange={(value) =>
            updateSettingsWith((s) => ({ ...s, monitoringIntervalMs: Number(value) }))
          }
          options={REFRESH_OPTIONS}
        />
      </SettingsField>

      <SettingsField
        anchor={settingAnchor("monitoringHostAlerts")}
        label="Alert when a host needs a look"
        hint="A background tab whose memory, disk or swap stays critical, or whose monitor goes offline, gets a notification and a status-bar chip. CPU does not alert: a busy CPU is not running out."
        hintTestId="settings-monitoring-host-alerts-hint"
        defaultState={registeredDefaultState("monitoringHostAlerts", settings, () =>
          updateSettingsWith((s) => ({ ...s, monitoringHostAlerts: undefined }))
        )}
      >
        <Toggle
          checked={settings.monitoringHostAlerts ?? true}
          onCheckedChange={(checked) =>
            updateSettingsWith((s) => ({ ...s, monitoringHostAlerts: checked }))
          }
          data-testid="toggle-monitoring-host-alerts"
        />
      </SettingsField>
    </>
  );
}
