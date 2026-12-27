import { useLayoutEffect, useMemo, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { hiddenAutomationRuns } from "@/store/hiddenWhileDeleting";
import { useScheduleTrouble } from "@/components/Schedules/useScheduleTrouble";
import { automationsBadge, type CountAttention } from "@/utils/attention";
import { clock } from "@/utils/clock";
import { itemId, useWithoutHidden } from "@/utils/hiddenItems";
import { useAutomationSectionOpen, useAutomationSections } from "./automationSections";
import { failuresSince, scheduleGaps } from "./historyEntries";

/** When this app session started: what failed before it is not news (#9496). */
const SESSION_START = clock.now();

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * Since when a failure is unseen for the Automations badge (#9496): the last
 * time the History was open, the same mark the closed History's "N new
 * failures" counts from (#6448), and never before this session started, so
 * the run history kept from earlier sessions does not light the badge.
 */
export function automationsBadgeSince(
  seenAt: string | null,
  sessionStart: number = SESSION_START
): number {
  const seen = seenAt === null ? -Infinity : Date.parse(seenAt) || -Infinity;
  return Math.max(seen, sessionStart);
}

/**
 * Leaving the Automations view with its History open means its runs were seen
 * (#9519): the History only marks them seen when it closes, and a view left
 * with it open never closes it. Before paint, so the badge never flashes.
 */
function useSeenOnLeavingHistory(viewing: boolean): void {
  const historyOpen = useAutomationSectionOpen("history");
  const wasViewing = useRef(viewing);
  useLayoutEffect(() => {
    if (wasViewing.current && !viewing && historyOpen) {
      useAutomationSections.setState({ historySeenAt: new Date().toISOString() });
    }
    wasViewing.current = viewing;
  }, [viewing, historyOpen]);
}

/**
 * The Automations activity-bar badge (#9496): the runs and scheduled times
 * that failed while the user was elsewhere, plus the schedules that are on
 * but blocked (not under the global pause, when nothing runs). The failures
 * go once the History was open, as its "N new failures" does; a blocked
 * schedule goes when it can run again. Nothing while the view shows.
 */
export function useAutomationsAttention(): CountAttention | null {
  const runs = useWithoutHidden(
    hiddenAutomationRuns,
    useAppStore((s) => s.automationRuns),
    itemId
  );
  const schedules = useAppStore((s) => s.schedules);
  const paused = useAppStore((s) => s.schedulesPaused);
  const viewing = useAppStore((s) => s.sidebarView === "automations" && sidebarShown(s));
  const seenAt = useAutomationSections((s) => s.historySeenAt);
  const { blocked } = useScheduleTrouble();
  useSeenOnLeavingHistory(viewing);

  return useMemo(() => {
    if (viewing) return null;
    const failed = failuresSince(
      runs,
      scheduleGaps(schedules, NO_NAMES),
      automationsBadgeSince(seenAt)
    );
    return automationsBadge(failed.runs.length + failed.gaps.length, paused ? 0 : blocked);
  }, [viewing, runs, schedules, seenAt, paused, blocked]);
}
