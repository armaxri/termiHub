import type { TabGroup } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import type { TabActivity } from "./tabActivity";
import { hiddenActivitySummary } from "./tabOverflowStatus";

/** What a tab group's chip says and draws of its tabs' unseen activity (#8436). */
export interface TabGroupActivity {
  /** Each of the group's tabs' shown activity, in tree order. */
  activities: Array<TabActivity | undefined>;
  /** "1 bell, 2 with new output"; empty when none has any. */
  words: string;
  /** The strongest: a bell outranks output; `undefined` when none has any. */
  mark: TabActivity | undefined;
}

/**
 * The unseen activity of a tab group's tabs (#8436), summed the way the tab
 * strip's "N more" button sums its hidden tabs (`hiddenActivitySummary`): a
 * bell in any tab draws the bell, else output draws the dot. `activityOf` is
 * the strip's own view of a tab's mark, so output counts only while
 * Settings ▸ Terminal ▸ "Mark background tabs with new output" is on. A tab's
 * mark goes when the tab is shown, and the chip's with it.
 */
export function tabGroupActivity(
  group: TabGroup,
  activityOf: (tabId: string) => TabActivity | undefined
): TabGroupActivity {
  const activities = getAllLeaves(group.rootPanel).flatMap((leaf) =>
    leaf.tabs.map((tab) => activityOf(tab.id))
  );
  return { activities, ...hiddenActivitySummary(activities) };
}
