import { Check, Timer } from "lucide-react";
import {
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import { MONITORING_INTERVAL_OPTIONS, resolveMonitoringIntervalMs } from "@/types/monitoring";
import { useProjectedSettings } from "@/store/useProjectedSettings";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Format a refresh interval (ms) as a spaced label like "2 s" (#5628). */
export function formatRefreshInterval(ms: number): string {
  return `${ms / 1000} s`;
}

/** Props for {@link MonitoringRefreshOptions}. */
export interface MonitoringRefreshOptionsProps {
  /** Current refresh interval in ms. */
  intervalMs: number;
  /** Change the refresh interval. */
  onSetInterval: (intervalMs: number) => void | Promise<void>;
  /** Test id prefix of each option; the option's ms follow it. */
  testIdPrefix?: string;
}

/**
 * The refresh interval options (`1 s`, `2 s (default)`, …) as one radio group,
 * the one list every refresh menu shows (#9340): the host menu's submenu and an
 * Open connections monitor row's menu. The "(default)" mark follows Settings ▸
 * Monitoring ▸ Refresh every (#9209).
 */
export function MonitoringRefreshOptions({
  intervalMs,
  onSetInterval,
  testIdPrefix = "monitoring-interval",
}: MonitoringRefreshOptionsProps) {
  const defaultMs = resolveMonitoringIntervalMs(useProjectedSettings().monitoringIntervalMs);
  return (
    <MenuRadioGroup value={String(intervalMs)} onValueChange={(v) => onSetInterval(Number(v))}>
      {MONITORING_INTERVAL_OPTIONS.map((opt) => (
        <MenuRadioItem
          key={opt}
          className="monitoring-menu__radio"
          value={String(opt)}
          data-testid={`${testIdPrefix}-${opt}`}
        >
          <MenuItemIndicator className="monitoring-menu__radio-indicator">
            <Check size={ICON_SIZE.sm} />
          </MenuItemIndicator>
          <span className="monitoring-menu__radio-label">
            {formatRefreshInterval(opt)}
            {opt === defaultMs && " (default)"}
          </span>
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}

/** Props for {@link MonitoringRefreshSubmenu}. */
export interface MonitoringRefreshSubmenuProps {
  /** Current refresh interval in ms. */
  intervalMs: number;
  /** Whether a monitor is resolvable (the options are disabled otherwise). */
  enabled: boolean;
  /** Change the refresh interval. */
  onSetInterval: (intervalMs: number) => void | Promise<void>;
  /** Test id of the `Refresh: 2 s ▸` row. */
  triggerTestId?: string;
  /** Test id of the options' submenu surface. */
  menuTestId?: string;
  /** Test id prefix of each option; see {@link MonitoringRefreshOptionsProps.testIdPrefix}. */
  optionTestIdPrefix?: string;
}

/**
 * The host menu's refresh interval as one `Refresh: 2 s ▸` row (#5628): the
 * options ({@link MonitoringRefreshOptions}) live in a submenu instead of four
 * rows under a heading, which kept the host menu from fitting an 800×600 window.
 * An Open connections monitor row's "…" menu shows the same row (#9353).
 */
export function MonitoringRefreshSubmenu({
  intervalMs,
  enabled,
  onSetInterval,
  triggerTestId = "monitoring-refresh-trigger",
  menuTestId = "monitoring-refresh-menu",
  optionTestIdPrefix,
}: MonitoringRefreshSubmenuProps) {
  return (
    <MenuSub>
      <MenuSubTrigger
        icon={<Timer size={ICON_SIZE.sm} />}
        disabled={!enabled}
        data-testid={triggerTestId}
      >
        Refresh: {formatRefreshInterval(intervalMs)}
      </MenuSubTrigger>
      <MenuSubContent sideOffset={4} data-testid={menuTestId}>
        <MonitoringRefreshOptions
          intervalMs={intervalMs}
          onSetInterval={onSetInterval}
          testIdPrefix={optionTestIdPrefix}
        />
      </MenuSubContent>
    </MenuSub>
  );
}
