import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import { concernText, lastRunAttention } from "./scheduleStatus";
import { useScheduleLabels } from "./useScheduleLabels";

/** A schedule that is on but cannot run, and why. */
export interface BlockedSchedule {
  name: string;
  reason: string;
}

/** What is wrong with the schedules that are on, as the status bar says it. */
export interface ScheduleTrouble {
  /** The schedules that are on. */
  on: ScheduleView[];
  /** How many of them are blocked (their automation or connections are gone). */
  blocked: number;
  /**
   * The blocked ones and why, in a few words ("its connections were deleted"),
   * from the reason the sidebar's row shows (#8406).
   */
  blockedSchedules: BlockedSchedule[];
  /** The last runs that need attention ("1 failed"), or empty. */
  concern: string;
}

/**
 * The trouble of the schedules that are on, from one source for every place that
 * counts them: the status bar and Settings ▸ Schedules (#5860).
 */
export function useScheduleTrouble(): ScheduleTrouble {
  const schedules = useAppStore((s) => s.schedules);
  const { automations, connections, blockedShort } = useScheduleLabels();
  const on = schedules.filter((x) => x.enabled);
  const concerns = on.map(lastRunAttention);
  const concern = concernText(
    concerns.filter((c) => c === "error").length,
    concerns.filter((c) => c === "warning").length
  );
  // Not before the library and the connections have loaded.
  const loaded = automations.length > 0 && connections.length > 0;
  const blockedSchedules = loaded
    ? on.flatMap((x) => {
        const reason = blockedShort(x);
        return reason === null ? [] : [{ name: x.name, reason }];
      })
    : [];
  return { on, blocked: blockedSchedules.length, blockedSchedules, concern };
}
