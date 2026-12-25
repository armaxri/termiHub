/**
 * The guard for replacing the whole layout (#8542): launching a workspace
 * closes every open tab, so each live session ends and each unsaved editor is
 * discarded. It assesses every tab through the same bulk-close assessment a
 * tab group close uses ({@link assessTabsLoss}), so the two cannot drift
 * apart, and names the unsaved editors for the dialog. A later "close
 * workspace" action (#8543) replaces the layout the same way and reuses it.
 *
 * It takes the store state from its caller instead of importing the root
 * store, so the layout-persistence slice can call it (#2881).
 */
import { assessTabsLoss, lossParts, type BulkCloseMaps } from "@/utils/bulkCloseLoss";
import { dirtyEditorTabs } from "@/utils/tabLiveSession";
import type { TerminalTab } from "@/types/terminal";

/** What replacing the layout would lose: live sessions and unsaved editors. */
export interface LayoutLoss {
  /** Sessions that end (including connections still starting). */
  liveCount: number;
  /** Of {@link LayoutLoss.liveCount}, those known to run a program. */
  runningCount: number;
  /** Titles of the editor tabs holding unsaved changes, in tab order. */
  dirtyNames: string[];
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
  // A non-terminal tab holding a session (a file browser) ends with the layout
  // too, though a tab close does not count it as a terminal session.
  const otherSessions = tabs.filter(
    (tab) => tab.contentType !== "terminal" && tab.sessionId && !tab.persistentConnectionId
  ).length;
  const liveCount = assessed.liveCount + otherSessions;
  const dirtyNames = dirtyEditorTabs(tabs, maps.editorDirtyTabs).map((tab) => tab.title);
  if (liveCount === 0 && dirtyNames.length === 0) return null;
  return { liveCount, runningCount: assessed.runningCount, dirtyNames };
}

/**
 * The losses as phrases for the confirm's body: "stop 1 running program",
 * "end 2 live sessions", "discard unsaved changes in “notes.md”".
 */
export function layoutLossParts(loss: LayoutLoss): string[] {
  return lossParts(loss.liveCount, loss.dirtyNames.length, loss.runningCount, loss.dirtyNames);
}
