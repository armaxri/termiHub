import { useState } from "react";
import { CalendarClock, Pause, Play } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  useScheduleTrouble,
  type ScheduleTrouble,
} from "@/components/Schedules/useScheduleTrouble";
import {
  showSchedule,
  showSchedulesInSidebar,
} from "@/components/AutomationSidebar/automationSections";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { attemptLabel, scheduleChipDetails } from "@/components/Schedules/scheduleStatus";
import { pauseAllLabel, pauseSchedules } from "@/components/Schedules/pauseSchedules";
import { BLOCKED_WORD } from "@/components/Sidebar/wordMark";
import { AttentionMark, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { schedulesBlockedCount } from "@/utils/attention";
import { countOf } from "@/utils/joinWords";
import { StatusBarCount } from "./StatusBarLabel";
import { StatusBarMenu } from "./StatusBarMenu";
/**
 * Whether {@link ScheduleStatus} draws anything: while any schedule is
 * enabled. The hidden status bar's fallback pill (#9500) asks this, so the
 * chip shows there exactly when it would show in the bar.
 */
export function useScheduleStatusShown(): boolean {
  return useScheduleTrouble().on.length > 0;
}

/** One schedule that needs a look, as the chip's menu lists it (#10266). */
export interface ScheduleToShow {
  id: string;
  name: string;
  /** Why, in a word: "failed", "blocked", "missed". */
  why: string;
}

/**
 * The schedules the chip's menu offers to show (#10266), each once: the
 * failed runs first (the order the tooltip names them in), then the blocked
 * ones, which wait for the user, then the runs that did not (fully) happen.
 */
export function schedulesToShow(
  trouble: Pick<ScheduleTrouble, "concerns" | "blockedSchedules">
): ScheduleToShow[] {
  const concern = (c: ScheduleTrouble["concerns"][number]) => ({
    id: c.id,
    name: c.name,
    why: attemptLabel(c.kind).toLowerCase(),
  });
  const all = [
    ...trouble.concerns.filter((c) => c.tone === "error").map(concern),
    ...trouble.blockedSchedules.map(({ id, name }) => ({
      id,
      name,
      why: t(BLOCKED_WORD).toLowerCase(),
    })),
    ...trouble.concerns.filter((c) => c.tone !== "error").map(concern),
  ];
  return all.filter((x, i) => all.findIndex((y) => y.id === x.id) === i);
}

/**
 * Status-bar indicator for scheduled runs: "N schedules on"
 * while any schedule is enabled ("1 of 3 schedules blocked" when some cannot
 * start, #8539) — scheduled runs type into remote hosts
 * unattended, so their existence must always be visible — or "Schedules
 * paused" under the global pause. Renders nothing when no schedule is enabled.
 * Its menu is the one every status-bar chip uses ({@link StatusBarMenu}),
 * structured as the Automations chip's beside it (#10266): a "Show “…”" per
 * schedule that needs a look ({@link schedulesToShow}), each revealing that
 * schedule's row ({@link showSchedule}), what runs next, Pause all / Resume
 * all schedules, and Show all schedules (the Schedules section).
 * With the status bar hidden it shows in the fallback pill at the top right
 * (`HiddenStatusBarPill`, #9500), so its existence stays visible there too.
 * Its tooltip and accessible name also say what runs next and which schedules
 * failed or did not run (#8586); a failed last run draws the bar's failure
 * mark (the red octagon), one that did not run its notice mark (the amber
 * triangle): the shapes the schedule's own row shows (#9495).
 */
export function ScheduleStatus() {
  // One that is blocked is on, but nothing starts.
  const trouble = useScheduleTrouble();
  const { on, blocked, concern, concerns, next } = trouble;
  const enabled = on.length;
  const running = useAppStore((s) => s.schedules.some((x) => x.running));
  const paused = useAppStore((s) => s.schedulesPaused);
  // A "Show “…”" moves focus to the schedule's row: the closing menu must not
  // take it back to the chip (#10266).
  const [keepFocus, setKeepFocus] = useState(false);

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
  const toShow = schedulesToShow(trouble);
  const click =
    toShow.length === 0
      ? "Click to show, pause or resume them."
      : `Click to show the ${toShow.length === 1 ? "schedule" : "schedules"} that ${
          toShow.length === 1 ? "needs" : "need"
        } a look, pause or resume them.`;
  const tooltip = paused
    ? `All schedules are paused — no scheduled run fires. ${click}`
    : `Scheduled automations send input to their target hosts automatically. ${click}`;
  const said = [`${label}.`, ...details, tooltip].join(" ");
  // What runs next, as the tooltip says it, without its full stop.
  const nextText = paused || !next ? null : scheduleChipDetails(next, [])[0].replace(/\.$/u, "");

  return (
    <StatusBarMenu
      label={said}
      testId="schedule-status"
      className={`status-bar__item--with-icon${warning ? " status-bar__item--warning" : ""}`}
      triggerAttributes={{
        "data-status-warning": warning || failed || notRun ? "true" : undefined,
      }}
      menuTestId="schedule-status-menu"
      width="wide"
      onOpenChange={(open) => {
        if (open) setKeepFocus(false);
      }}
      keepFocusOnClose={keepFocus}
      value={
        <>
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
        </>
      }
    >
      {toShow.map((x) => (
        <MenuItem
          key={x.id}
          onSelect={() => {
            setKeepFocus(true);
            showSchedule(x.id);
          }}
          data-testid={`schedule-status-show-${x.id}`}
        >
          {`Show “${x.name}” (${x.why})`}
        </MenuItem>
      ))}
      {nextText !== null && <MenuLabel data-testid="schedule-status-next">{nextText}</MenuLabel>}
      {(toShow.length > 0 || nextText !== null) && <MenuSeparator />}
      <MenuItem
        icon={paused ? <Play size={ICON_SIZE.sm} /> : <Pause size={ICON_SIZE.sm} />}
        onSelect={() => void pauseSchedules(!paused)}
        data-testid="schedule-status-pause"
      >
        {pauseAllLabel(paused)}
      </MenuItem>
      <MenuItem onSelect={showSchedulesInSidebar} data-testid="schedule-status-open">
        Show all schedules
      </MenuItem>
    </StatusBarMenu>
  );
}
