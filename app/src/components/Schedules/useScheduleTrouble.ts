import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import {
  concernText,
  earliestNextRun,
  scheduleConcerns,
  type NextScheduledRun,
  type ScheduleConcern,
} from "./scheduleStatus";
import { useScheduleLabels } from "./useScheduleLabels";

/** A schedule that is on but cannot run, and why. */
export interface BlockedSchedule {
  /** The schedule's id, so the chip's menu can show its row (#10266). */
  id: string;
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
  /** The schedules behind {@link concern}, the failures first (#8586). */
  concerns: ScheduleConcern[];
  /**
   * The run that comes first among the schedules that are on and not
   * blocked, or `null` (#8586). The global pause is the caller's to apply.
   */
  next: NextScheduledRun | null;
}

/**
 * The trouble of the schedules that are on, from one source for every place that
 * counts them: the status bar and Settings ▸ Schedules (#5860).
 */
export function useScheduleTrouble(): ScheduleTrouble {
  const schedules = useAppStore((s) => s.schedules);
  const { automations, connections, blockedShort, targets } = useScheduleLabels();
  const on = schedules.filter((x) => x.enabled);
  const concerns = scheduleConcerns(on);
  const concern = concernText(
    concerns.filter((c) => c.tone === "error").length,
    concerns.filter((c) => c.tone === "warning").length
  );
  // Not before the library and the connections have loaded.
  const loaded = automations.length > 0 && connections.length > 0;
  const blockedIds = new Set<string>();
  const blockedSchedules = loaded
    ? on.flatMap((x) => {
        const reason = blockedShort(x);
        if (reason === null) return [];
        blockedIds.add(x.id);
        return [{ id: x.id, name: x.name, reason }];
      })
    : [];
  // One that is blocked names no next run: nothing would happen then.
  const first = earliestNextRun(on.filter((x) => !blockedIds.has(x.id)));
  const next =
    first?.nextRunAt !== undefined
      ? { name: first.name, at: first.nextRunAt, targets: targets(first.targets).label }
      : null;
  return {
    on,
    blocked: blockedSchedules.length,
    blockedSchedules,
    concern,
    concerns,
    next,
  };
}
