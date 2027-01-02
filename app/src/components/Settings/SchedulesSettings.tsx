import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui";
import { InlineStatus } from "@/components/ui/InlineStatus";
import { useAppStore } from "@/store/appStore";
import { showSchedulesInSidebar } from "@/components/AutomationSidebar/automationSections";
import {
  useScheduleTrouble,
  type BlockedSchedule,
} from "@/components/Schedules/useScheduleTrouble";
import { BLOCKED_WORD } from "@/components/Sidebar/wordMark";
import { t } from "@/i18n/catalog";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/** "3 schedules, 2 on", "1 schedule, off", "No schedules yet". */
export function schedulesSummary(total: number, on: number, paused: boolean): string {
  if (total === 0) return "No schedules yet.";
  const count = total === 1 ? "1 schedule" : `${total} schedules`;
  const state = on === 0 ? "none on" : on === total ? "all on" : `${on} on`;
  return `${count}, ${total === 1 ? (on === 1 ? "on" : "off") : state}${paused ? "; all paused" : ""}.`;
}

/** How many blocked schedules the line names before "and N more". */
const NAMED_BLOCKED = 3;

/**
 * Which schedules are blocked and why, with the reason the sidebar's row
 * shows (#8406): `"Nightly" is blocked: its connections were deleted`, or
 * `2 blocked: "A" (its automation was deleted), "B" (…)`.
 */
export function blockedSchedulesText(blocked: readonly Omit<BlockedSchedule, "id">[]): string {
  const word = t(BLOCKED_WORD).toLowerCase();
  if (blocked.length === 0) return "";
  if (blocked.length === 1) return `${quoteName(blocked[0].name)} is ${word}: ${blocked[0].reason}`;
  const named = blocked.slice(0, NAMED_BLOCKED).map((b) => `${quoteName(b.name)} (${b.reason})`);
  const more = blocked.length - named.length;
  return `${blocked.length} ${word}: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/**
 * What needs fixing, as the status bar counts it, with the reason:
 * `"Nightly" is blocked: its connections were deleted · 1 failed`, or "".
 */
export function schedulesTroubleText(
  blocked: readonly Omit<BlockedSchedule, "id">[],
  concern: string
): string {
  return [blockedSchedulesText(blocked), concern].filter(Boolean).join(" · ");
}

/**
 * Settings ▸ Automation ▸ Schedules (#5860). Schedules have one list, in
 * the Automations sidebar next to the automations they run, where they are
 * created, edited, paused and deleted. This page says so, shows how many there
 * are and what needs fixing (as the status bar does, with which schedule is
 * blocked and why), and opens that list,
 * also when the Automations view is hidden from the activity bar.
 */
export function SchedulesSettings() {
  const schedules = useAppStore((s) => s.schedules);
  const paused = useAppStore((s) => s.schedulesPaused);
  const { on, blockedSchedules, concern } = useScheduleTrouble();
  const trouble = schedulesTroubleText(blockedSchedules, concern);

  return (
    <div
      {...settingAnchorProps(settingAnchor("schedules"))}
      className="settings-panel__section"
      data-testid="schedules-settings"
    >
      <SettingsSectionHeading>Schedules</SettingsSectionHeading>
      <p className="settings-panel__description">
        Scheduled automations send input to their target hosts automatically while termiHub is
        running. They are listed in the Automations sidebar, next to the automations they run:
        create, edit, turn off or delete one there, or pause them all.
      </p>
      <p className="settings-panel__description" data-testid="schedules-settings-summary">
        {schedulesSummary(schedules.length, on.length, paused)}
      </p>
      {trouble && (
        // A warning carries its glyph and its reason, never its colour alone (#8406).
        <div className="schedules-settings__trouble">
          <InlineStatus
            kind="warning"
            message={`${trouble}.`}
            testId="schedules-settings-trouble"
          />
        </div>
      )}
      <div>
        <Button
          variant={trouble ? "primary" : "secondary"}
          size="sm"
          icon={<CalendarClock size={ICON_SIZE.sm} />}
          onClick={showSchedulesInSidebar}
          data-testid="schedules-settings-open"
        >
          {trouble ? "Fix in automations" : "Open schedules"}
        </Button>
      </div>
    </div>
  );
}
