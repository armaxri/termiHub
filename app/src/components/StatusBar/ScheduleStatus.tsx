import { CalendarClock } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useScheduleTrouble } from "@/components/Schedules/useScheduleTrouble";
import { showSchedulesInSidebar } from "@/components/AutomationSidebar/automationSections";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { scheduleChipDetails } from "@/components/Schedules/scheduleStatus";
import { BLOCKED_WORD } from "@/components/Sidebar/wordMark";
import { AttentionMark } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { schedulesBlockedCount } from "@/utils/attention";
import { countOf } from "@/utils/joinWords";
import { StatusBarCount } from "./StatusBarLabel";
import { StatusBarTip } from "./StatusBarTip";
/**
 * Whether {@link ScheduleStatus} draws anything: while any schedule is
 * enabled. The hidden status bar's fallback pill (#9500) asks this, so the
 * chip shows there exactly when it would show in the bar.
 */
export function useScheduleStatusShown(): boolean {
  return useScheduleTrouble().on.length > 0;
}

/**
 * Status-bar indicator for scheduled runs: "N schedules on"
 * while any schedule is enabled ("1 of 3 schedules blocked" when some cannot
 * start, #8539) — scheduled runs type into remote hosts
 * unattended, so their existence must always be visible — or "Schedules
 * paused" under the global pause. Clicking it opens the Schedules section of
 * the Automations sidebar, where the schedules are managed. Renders nothing when no schedule is enabled.
 * With the status bar hidden it shows in the fallback pill at the top right
 * (`HiddenStatusBarPill`, #9500), so its existence stays visible there too.
 * Its tooltip and accessible name also say what runs next and which schedules
 * failed or did not run (#8586); a failed last run draws the bar's failure
 * mark (the red octagon), one that did not run its notice mark (the amber
 * triangle): the shapes the schedule's own row shows (#9495).
 */
export function ScheduleStatus() {
  // One that is blocked is on, but nothing starts.
  const { on, blocked, concern, concerns, next } = useScheduleTrouble();
  const enabled = on.length;
  const running = useAppStore((s) => s.schedules.some((x) => x.running));
  const paused = useAppStore((s) => s.schedulesPaused);

  if (enabled === 0) return null;

  // Something is blocked: the bar says so first, in the warning colour
  // (#6390), so its short form is that colour and the warning count (#6421).
  // A blocked schedule waits for the user; a failed run is not amber (#8586).
  const warning = !paused && blocked > 0;
  const failed = !paused && concerns.some((c) => c.tone === "error");
  const notRun = !paused && !failed && concerns.length > 0;
  const runningText = running ? " · running" : "";
  const onText = `${countOf(enabled, "schedule")} on${runningText}`;
  const label = paused
    ? "Schedules paused"
    : blocked > 0
      ? // Each schedule counted once (#8539): "1 of 3 schedules blocked".
        `${schedulesBlockedCount(blocked, enabled, t(BLOCKED_WORD).toLowerCase())}${runningText}${
          concern ? ` · ${concern}` : ""
        }`
      : concern
        ? `${concern} · ${onText}`
        : onText;
  // Under the global pause nothing runs next; what went wrong still stands.
  const details = scheduleChipDetails(paused ? null : next, concerns);
  const tooltip = paused
    ? "All schedules are paused — no scheduled run fires. Click to manage schedules."
    : "Scheduled automations send input to their target hosts automatically. Click to manage schedules.";
  const said = [`${label}.`, ...details, tooltip].join(" ");

  return (
    <StatusBarTip content={said}>
      <button
        className={`status-bar__item status-bar__item--interactive status-bar__item--with-icon${
          warning ? " status-bar__item--warning" : ""
        }`}
        // The state first (#6415): its short form shows only the count.
        aria-label={said}
        data-testid="schedule-status"
        data-status-warning={warning || failed || notRun ? "true" : undefined}
        onClick={showSchedulesInSidebar}
      >
        {/* Its short form is the calendar and the count, in the warning colour
            when one is blocked: the number never shows without its icon. */}
        <StatusBarCount icon={<CalendarClock size={ICON_SIZE.xs} />} text={label} />
        {(failed || notRun) && (
          <AttentionMark
            tone={failed ? "error" : "notice"}
            className="status-bar__attention-dot"
            testId="schedule-status-mark"
          />
        )}
      </button>
    </StatusBarTip>
  );
}
