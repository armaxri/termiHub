/**
 * "Move all tabs to window ▸" (#8698): merge this window into another one.
 *
 * Every tab that can move goes through the close dialog's bulk hand-off
 * ({@link handOffWindowTabs}), then the move ends like a single tab's
 * ({@link finishTabMove}): the destination comes to the front, and a secondary
 * window left without tabs closes. The main window never closes this way; it
 * stays open, empty. When the hand-off stops part-way, the tabs that arrived
 * leave this window, the rest stay, and one toast offers Retry.
 */
import type { StateCreator } from "zustand";
import { toast } from "@/components/ui";
import type { MoveWindowTarget } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import type { AppState } from "./appStore";
import { layoutWithoutTabs } from "./departedTabsLayout";
import type { LayoutAwareState, LayoutReducerResult } from "./layoutHelpers";
import { handOffWindowTabs } from "./slices/windowManagementSlice";
import { describeMoveTarget, finishTabMove } from "./tabMoveFeedback";
import { prunedTabsState, releaseTabFromSharedRegions } from "./tabTeardown";
import { removeTransferSessionsFromWindow } from "./windowHelpers";
import { notifyWorkflowTabDeparted } from "./workflowSessionTriggers";

/** The store access the move needs; the tab-groups slice passes its own. */
export interface MoveAllTabsStore {
  get: () => AppState;
  set: Parameters<StateCreator<AppState>>[0];
  /** The layout reseed of a non-intent structural writer (`createLayoutCommit`). */
  setAndReseed: (reducer: (state: LayoutAwareState) => LayoutReducerResult) => void;
}

/** "the tabs", or "2 of 5 tabs" when some of them did arrive. */
function failedTabsPhrase(moved: number, attempted: number): string {
  if (moved === 0) return "the tabs";
  const left = attempted - moved;
  return `${left} of ${attempted} ${attempted === 1 ? "tab" : "tabs"}`;
}

/** Drop the tabs that arrived in the destination from this window, as a move does. */
function removeMovedTabs(
  store: MoveAllTabsStore,
  movedTabIds: readonly string[],
  transferSessionIds: string[]
): void {
  if (movedTabIds.length === 0) return;
  const departed = new Set(movedTabIds);
  for (const tabId of movedTabIds) {
    // The old ids exist in no window now: release them from the shared
    // regions and drop their on-connect records, as one tab's move does (#4313,
    // #4784). Their sessions are moving, not closing.
    releaseTabFromSharedRegions(store.get, tabId);
    notifyWorkflowTabDeparted(store, tabId);
  }
  store.setAndReseed((state) => ({
    ...prunedTabsState(state, movedTabIds),
    ...layoutWithoutTabs(state, departed),
    zoomedTabId:
      state.zoomedTabId !== null && departed.has(state.zoomedTabId) ? null : state.zoomedTabId,
    // The moved transfers follow their sessions (#1951).
    ...removeTransferSessionsFromWindow(state, transferSessionIds),
  }));
}

/** Move every tab of this window to `target`, ending like a single tab's move. */
export async function moveAllTabsToWindow(
  store: MoveAllTabsStore,
  target: MoveWindowTarget
): Promise<void> {
  const retry = (next: MoveWindowTarget) => () => void moveAllTabsToWindow(store, next);
  let result;
  try {
    result = await handOffWindowTabs(store.get, store.set, target);
  } catch (err) {
    // An unsaved editor that cannot travel: nothing moved.
    frontendLog("multi_window", `move all tabs to window refused: ${errorMessage(err)}`);
    toast.failure({
      title: `Couldn't move the tabs to ${describeMoveTarget(target)}`,
      reason: err,
      retry: retry(target),
    });
    return;
  }
  const { moved, attempted, error, label } = result;
  removeMovedTabs(
    store,
    moved.map((tab) => tab.id),
    result.transferSessionIds
  );
  if (error !== null) {
    // The tabs that did not arrive stay here: their sessions are not moving.
    const arrived = new Set(moved.flatMap((tab) => (tab.sessionId ? [tab.sessionId] : [])));
    for (const sessionId of result.sessionIds) {
      if (!arrived.has(sessionId)) store.get().clearMovingSession(sessionId);
    }
    frontendLog("multi_window", `move all tabs to window failed: ${errorMessage(error)}`);
    // A new window that opened already holds the first tabs: Retry fills it.
    const retryTarget: MoveWindowTarget = label === null ? target : { kind: "existing", label };
    toast.failure({
      title: `Couldn't move ${failedTabsPhrase(moved.length, attempted.length)} to ${describeMoveTarget(retryTarget)}`,
      reason: error,
      retry: retry(retryTarget),
    });
    return;
  }
  if (moved.length === 0) return;
  await finishTabMove(store.get, target);
}
