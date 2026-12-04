import { CalendarClock } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Tooltip } from "@/components/ui";
import { useScheduleTrouble } from "@/components/Schedules/useScheduleTrouble";
import { showSchedulesInSidebar } from "@/components/AutomationSidebar/automationSections";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarCount } from "./StatusBarLabel";
/**
 * Status-bar indicator for scheduled runs (PROD-043): "N schedules on"
 * while any schedule is enabled — scheduled runs type into remote hosts
 * unattended, so their existence must always be visible — or "Schedules
 * paused" under the global pause. Clicking it opens the Schedules section of
 * the Automations sidebar, where the schedules are managed. Renders nothing when no schedule is enabled.
 */
export function ScheduleStatus() {
  // One that will not run is on, but nothing starts (B-016).
  const { on, blocked, concern } = useScheduleTrouble();
  const enabled = on.length;
  const running = useAppStore((s) => s.schedules.some((x) => x.running));
  const paused = useAppStore((s) => s.schedulesPaused);

  if (enabled === 0) return null;

  // Something will not run: the bar says so first, in the warning colour
  // (#6390), so its short form is that colour and the warning count (#6421).
  const warning = !paused && (blocked > 0 || !!concern);
  const onText = `${enabled} schedule${enabled === 1 ? "" : "s"} on${running ? " · running" : ""}`;
  const label = paused
    ? "Schedules paused"
    : blocked > 0
      ? `${blocked} schedule${blocked === 1 ? "" : "s"} will not run · ${enabled} on${
          running ? " · running" : ""
        }${concern ? ` · ${concern}` : ""}`
      : concern
        ? `${concern} · ${onText}`
        : onText;
  const tooltip = paused
    ? "All schedules are paused — no scheduled run fires. Click to manage schedules."
    : "Scheduled automations send input to their target hosts automatically. Click to manage schedules.";

  return (
    <Tooltip content={`${label}. ${tooltip}`} side="top">
      <button
        className={`status-bar__item status-bar__item--interactive status-bar__item--with-icon${
          warning ? " status-bar__item--warning" : ""
        }`}
        // The state first (#6415): its short form shows only the count.
        aria-label={`${label}. ${tooltip}`}
        data-testid="schedule-status"
        data-status-warning={warning ? "true" : undefined}
        onClick={showSchedulesInSidebar}
      >
        <CalendarClock size={ICON_SIZE.xs} />
        <StatusBarCount text={label} />
      </button>
    </Tooltip>
  );
}
