/**
 * The guard for replacing the whole layout (#8542): launching a workspace
 * closes every open tab, so each live session ends and each unsaved editor is
 * discarded. It assesses every tab through the same bulk-close assessment a
 * tab group close uses ({@link assessTabsLoss}), so the two cannot drift
 * apart, and lists the sessions and unsaved editors for the shared loss list
 * (#9148). A later "close workspace" action (#8543) replaces the layout the
 * same way and reuses it.
 *
 * It takes the store state from its caller instead of importing the root
 * store, so the layout-persistence slice can call it (#2881).
 */
import { tabKindHoldsSession } from "@/utils/tabLiveSession";
import { assessTabsLoss, endedSessionRow, type BulkCloseMaps } from "@/utils/bulkCloseLoss";
import type { TerminalTab } from "@/types/terminal";
import type { CloseLossRows } from "@/types/window";

/** What replacing the layout would lose: live sessions and unsaved editors. */
export interface LayoutLoss {
  /** Sessions that end (including connections still starting). */
  liveCount: number;
  /** Of {@link LayoutLoss.liveCount}, those known to run a program. */
  runningCount: number;
  /** The sessions that end and the editors discarded, row by row (#9148). */
  rows: CloseLossRows;
}

/**
 * What replacing a layout holding `tabs` would lose, or `null` when nothing
 * would: no live session and no unsaved editor. Unlike a single close, a
 * layout replace asks about any live session whatever the close-confirm
 * choice, since it ends all of them at once and has no undo. A persistent
 * session detaches and keeps running, so it is not counted.
 */
export function assessLayoutReplace(tabs: TerminalTab[], maps: BulkCloseMaps): LayoutLoss | null {
  const assessed = assessTabsLoss(tabs, "pointer", maps);
  // A tab of another kind holding a session (a file browser) ends with the
  // layout too, though a tab close does not count it. Terminals and remote
  // desktops (#9542) are counted by the close rule above.
  const otherSessions = tabs.filter(
    (tab) => !tabKindHoldsSession(tab.contentType) && tab.sessionId && !tab.persistentConnectionId
  );
  const liveCount = assessed.liveCount + otherSessions.length;
  if (liveCount === 0 && assessed.dirtyCount === 0) return null;
  const rows: CloseLossRows = {
    sessions: [...assessed.rows.sessions, ...otherSessions.map((tab) => endedSessionRow(tab))],
    editors: assessed.rows.editors,
  };
  return { liveCount, runningCount: assessed.runningCount, rows };
}
