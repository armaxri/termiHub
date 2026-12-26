import { registeredDefaultState } from "./settingDefaultRules";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useState } from "react";
import { Checkbox, Select, Toggle, type SelectOption } from "@/components/ui";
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
import {
  DEFAULT_STATUS_BAR_METRICS,
  STATUS_BAR_METRICS,
  STATUS_BAR_METRIC_LABELS,
  resolveStatusBarMetrics,
  type StatusBarMetric,
} from "@/components/StatusBar/statusBarMetrics";
import { SettingsField } from "./SettingsField";
import "./MonitoringSettingsFields.css";
import { settingAnchor } from "./settingsAnchors";

/** The host menu's Refresh options, for the "Refresh every" select (#9209). */
const REFRESH_OPTIONS: SelectOption[] = MONITORING_INTERVAL_OPTIONS.map((ms) => ({
  value: String(ms),
  label: formatRefreshInterval(ms),
}));

/**
 * Host-monitoring defaults (#5754): whether local shell tabs collect host
 * metrics (off by default) and which metric chips the status bar shows (CPU,
 * memory, disk and network by default; swap is selectable). Also the one
 * severity scale (#9205), the refresh default (#9209) and background-host
 * alerts (#9206).
 */
export function MonitoringSettingsFields() {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const [warnError, setWarnError] = useState<string | undefined>();
  const [criticalError, setCriticalError] = useState<string | undefined>();
  const shown = resolveStatusBarMetrics(settings.statusBarMetrics);
  const thresholds = resolveSeverityThresholds(settings);

  /** Persist the chip set as an explicit list, kept in display order. */
  const toggleMetric = (metric: StatusBarMetric, checked: boolean) => {
    const next = STATUS_BAR_METRICS.filter((m) => (m === metric ? checked : shown.has(m)));
    updateSettingsWith((s) => ({ ...s, statusBarMetrics: next }));
  };

  return (
    <>
      <SettingsField
        anchor={settingAnchor("monitorLocalShells")}
        label="Monitor local shells"
        hint="Show CPU, memory, disk and network for this computer in local shell tabs."
        help="Remote sessions are monitored with Host monitoring."
        hintTestId="settings-monitor-local-shells-hint"
        helpTestId="settings-monitor-local-shells-help"
        defaultState={registeredDefaultState("monitorLocalShells", settings, () =>
          updateSettingsWith((s) => ({ ...s, monitorLocalShells: undefined }))
        )}
      >
        <Toggle
          checked={settings.monitorLocalShells ?? false}
          onCheckedChange={(checked) =>
            updateSettingsWith((s) => ({ ...s, monitorLocalShells: checked }))
          }
          data-testid="toggle-monitor-local-shells"
        />
      </SettingsField>

      <SettingsField
        anchor={settingAnchor("statusBarMetrics")}
        label="Status bar metrics"
        hint="The host metrics shown in the status bar. The host menu always lists every metric."
        hintTestId="settings-status-bar-metrics-hint"
        layout="stack"
        defaultState={registeredDefaultState(
          "statusBarMetrics",
          settings,
          () => updateSettingsWith((s) => ({ ...s, statusBarMetrics: undefined })),
          {
            defaultText: DEFAULT_STATUS_BAR_METRICS.map((m) => STATUS_BAR_METRIC_LABELS[m]).join(
              ", "
            ),
            testId: "settings-status-bar-metrics",
          }
        )}
      >
        <div
          className="monitoring-settings__metrics"
          role="group"
          aria-label="Status bar metrics"
          data-testid="settings-status-bar-metrics"
        >
          {STATUS_BAR_METRICS.map((metric) => {
            const id = `status-bar-metric-${metric}`;
            return (
              <span key={metric} className="monitoring-settings__metric">
                <Checkbox
                  id={id}
                  checked={shown.has(metric)}
                  onCheckedChange={(checked) => toggleMetric(metric, checked)}
                  data-testid={id}
                />
                <label htmlFor={id}>{STATUS_BAR_METRIC_LABELS[metric]}</label>
              </span>
            );
          })}
        </div>
      </SettingsField>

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
            : "Usage at which readings turn red, and a background host alerts."
        }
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
        hint="A host in a background tab that stays critical or goes offline gets a notification and a status-bar chip."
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
