import { useCallback } from "react";

import { useEffectiveSettings } from "@/services/workspaceSettings";
import {
  outputMarkEnabled,
  shownTabActivity,
  useTabActivityStore,
  type TabActivity,
} from "./tabActivity";

/**
 * Each tab's unseen-activity mark as the tab strip, the tab list and the
 * palette draw it (#8360): a bell always, output only while Settings ▸
 * Terminal ▸ "Mark background tabs with new output" is on.
 */
export function useTabActivityOf(): (tabId: string) => TabActivity | undefined {
  const activity = useTabActivityStore((s) => s.activity);
  const outputMarkOn = outputMarkEnabled(useEffectiveSettings().backgroundTabOutputMark);
  return useCallback(
    (tabId: string) => shownTabActivity(activity[tabId], outputMarkOn),
    [activity, outputMarkOn]
  );
}
