import { useLayoutEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { hiddenAutomationRuns } from "@/store/hiddenWhileDeleting";
import { useScheduleTrouble } from "@/components/Schedules/useScheduleTrouble";
import { automationsBadge, type CountAttention } from "@/utils/attention";
import { clock } from "@/utils/clock";
import { itemId, useWithoutHidden } from "@/utils/hiddenItems";
import { failuresSince, scheduleGaps } from "./historyEntries";

/** When this app session started: what failed before it is not news (#9496). */
const SESSION_START = clock.now();

const NO_NAMES: ReadonlyMap<string, string> = new Map();

interface AutomationsBadgeSeen {
  /**
   * When the user last left the Automations view (ISO), or `null` when they
   * did not look at it yet this session.
   */
  badgeSeenAt: string | null;
  setBadgeSeenAt: (badgeSeenAt: string) => void;
}

/**
 * What the Automations badge already showed the user (#9555). Looking at the
 * view acknowledges its failures, whatever state the History is in, as the
 * Services badge goes once that view was opened (#7091). The History keeps its
 * own mark (`historySeenAt`) for its "N new failures" (#6448), so that line
 * still leads to the exact runs.
 */
export const useAutomationsBadgeSeen = create<AutomationsBadgeSeen>((set) => ({
  badgeSeenAt: null,
  setBadgeSeenAt: (badgeSeenAt) => set({ badgeSeenAt }),
}));

/**
 * Since when a failure is unseen for the Automations badge (#9496, #9555): the
 * last time the user left the Automations view, and never before this session
 * started, so the run history kept from earlier sessions does not light the
 * badge.
 */
export function automationsBadgeSince(
  seenAt: string | null,
  sessionStart: number = SESSION_START
): number {
  const seen = seenAt === null ? -Infinity : Date.parse(seenAt) || -Infinity;
  return Math.max(seen, sessionStart);
}

/**
 * Leaving the Automations view marks what it showed as seen (#9555): every
 * failure until now, as the Services view acknowledges what it shows. Before
 * paint, so the badge never flashes back.
 */
function useSeenOnLeaving(viewing: boolean): void {
  const setBadgeSeenAt = useAutomationsBadgeSeen((s) => s.setBadgeSeenAt);
  const wasViewing = useRef(viewing);
  useLayoutEffect(() => {
    if (wasViewing.current && !viewing) setBadgeSeenAt(new Date().toISOString());
    wasViewing.current = viewing;
  }, [viewing, setBadgeSeenAt]);
}

/**
 * The Automations activity-bar badge (#9496): the runs and scheduled times
 * that failed while the user was elsewhere, plus the schedules that are on
 * but blocked (not under the global pause, when nothing runs). The failures
 * go once the user looked at the view, open History or not; a blocked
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
  const seenAt = useAutomationsBadgeSeen((s) => s.badgeSeenAt);
  const { blocked } = useScheduleTrouble();
  useSeenOnLeaving(viewing);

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
