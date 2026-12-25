import { registeredDefaultState } from "./settingDefaultRules";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Checkbox, Toggle } from "@/components/ui";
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

/**
 * Host-monitoring defaults (#5754): whether local shell tabs collect host
 * metrics (off by default) and which metric chips the status bar shows (CPU,
 * memory, disk and network by default; swap is selectable).
 */
export function MonitoringSettingsFields() {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const shown = resolveStatusBarMetrics(settings.statusBarMetrics);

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
    </>
  );
}
