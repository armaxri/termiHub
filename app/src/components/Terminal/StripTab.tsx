import { memo } from "react";
import type { BroadcastCue } from "@/utils/broadcastRole";
import type { TerminalTab } from "@/types/terminal";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { TabStatus } from "@/utils/tabStatus";
import type { TabActivity } from "./tabActivity";
import type { SessionEndKind } from "./dropCopy";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";
import type { ControllingWindow } from "@/utils/tabOwnership";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import type { TabGroupChoice, TabGroupMoveTarget } from "@/utils/tabGroupMove";
import { sessionTabPanelId } from "@/components/SplitView/paneA11y";
import type { SessionLogInfo } from "@/store/sessionLoggingState";
import { Tab } from "./Tab";
import { editorTabFile, tabMenuCapabilities } from "./tabMenuCapabilities";
import { copyEditorTabPath, revealEditorTabFile } from "./editorTabFile";
import type { SessionMenuAction } from "./terminalTabMenuItems";
import type { InlineRenameInputProps } from "@/components/ui";
import { bulkCloseCounts, isPinned } from "@/utils/pinnedTabs";
import { t } from "@/i18n/catalog";

/**
 * What a tab in the strip can do, addressed by tab id (#6586). `TabBar` makes
 * this object once, so a strip that re-renders (a scroll that changes the
 * hidden count, a status change on one tab) hands every other tab the same
 * props and leaves it alone.
 */
export interface StripTabActions {
  activate: (tabId: string) => void;
  keyboardActivate: (tabId: string) => void;
  close: (tabId: string) => void;
  clear: (tabId: string) => void;
  reset: (tabId: string) => void;
  save: (tabId: string) => void;
  openInEditor: (tabId: string) => void;
  copyToClipboard: (tabId: string) => void;
  toggleHorizontalScrolling: (tabId: string) => void;
  rename: (tabId: string) => void;
  closeOthers: (tabId: string) => void;
  closeToRight: (tabId: string) => void;
  closeAll: (tabId: string) => void;
  togglePinned: (tabId: string) => void;
  /** Maximize the tab over the window (#8864). */
  toggleMaximize: (tabId: string) => void;
  setColor: (tabId: string) => void;
  disconnect: (tabId: string) => void;
  /** Reconnect, restart or replace an ended session, as its strip does (#7928). */
  sessionAction: (tabId: string, action: SessionMenuAction) => void;
  contextMenuOpenChange: (open: boolean) => void;
  moveToNewWindow: (tabId: string) => void;
  moveToWindow: (tabId: string, label: string) => void;
  /** Move every tab of the strip's panel to a window (#8685). */
  movePanelToWindow: (target: MoveWindowTarget) => void;
  moveBy: (tabId: string, delta: -1 | 1) => void;
  moveToNewPanel: (tabId: string) => void;
  moveToPanel: (tabId: string, panelId: string) => void;
  /** Move the tab to another or a new tab group (#9418). */
  moveToTabGroup: (tabId: string, target: TabGroupMoveTarget) => void;
  stopRecording: () => void;
  /** Stop logging the tab's session output (#8817). */
  stopLogging: (tabId: string) => void;
  stopAutomation: (tabId: string) => void;
  runAutomation: (tabId: string) => void;
  focusOwningWindow: (label: string) => void;
}

interface StripTabProps {
  tab: TerminalTab;
  actions: StripTabActions;
  /** The tab's place in its strip. */
  index: number;
  /** How many tabs the strip holds. */
  count: number;
  /**
   * How many of the strip's tabs are pinned (#7060); they come first. A tab
   * does not move across that boundary, and the bulk closes skip them.
   */
  pinnedCount: number;
  /** It holds a live session, so "Disconnect" is offered. */
  liveSession: boolean;
  /**
   * What an ended, dropped or failed session offers in the menu (#7928):
   * Reconnect, Restart or Start new shell. `null` or omitted while live.
   */
  sessionAction?: SessionMenuAction | null;
  horizontalScrolling: boolean;
  isDirty: boolean;
  tabColor?: string;
  windows: WindowInfo[];
  currentWindowLabel: string | null;
  displayTitle: string;
  otherTitles: string;
  /** The host of an editor tab's remote file, for its tooltip (#9234). */
  fileHost?: string;
  /** The agent an agent connection editor tab is on, for its tooltip (#10234). */
  editorAgentName?: string;
  /** The tab's broadcast role cue (#9114); omitted when it has none. */
  broadcast?: BroadcastCue;
  isRecording: boolean;
  /** The tab's transcript while its output is logged (#8817); omitted while not. */
  logging?: SessionLogInfo | null;
  runningAutomation: RunningAutomationInfo | null;
  controlledByWindow: ControllingWindow | null;
  status?: TabStatus;
  /** How an ended session ended, for its mark's icon (#8279). */
  endKind?: SessionEndKind;
  /** The status in words, when the mark's own word does not say it (#7112). */
  statusLabel?: string;
  /** Output or a bell the tab got while not shown (#8360). */
  activity?: TabActivity;
  /** The group's other panels, for "Move to panel ▸" (#6750); shared by the strip. */
  moveTargets: readonly PanelMoveTarget[];
  /** The window's other tab groups, for "Move to tab group ▸" (#9418); shared by the strip. */
  tabGroupTargets?: readonly TabGroupChoice[];
  /** The inline rename field while this tab is being renamed (#7929). */
  rename?: InlineRenameInputProps;
}

/**
 * One tab of the strip (#6586): a memoised {@link Tab} bound to its id. Takes
 * only values and the shared id-based actions, so it re-renders only when
 * something about this tab changed.
 */
export const StripTab = memo(function StripTab({
  tab,
  actions,
  index,
  count,
  pinnedCount,
  liveSession,
  ...shown
}: StripTabProps) {
  const id = tab.id;
  const pinned = isPinned(tab);
  const alone = count === 1;
  // Moves stop at the pinned boundary (#7060), like a drag.
  const first = index === 0 || (!pinned && index === pinnedCount);
  const last = index === count - 1 || (pinned && index === pinnedCount - 1);
  // A move that stops at the pinned boundary, not the strip's end, says so (#9752).
  const pinnedStop = t("tabMove.pinnedBoundary");
  const moveOffReasons = {
    left: first && index > 0 ? pinnedStop : undefined,
    right: last && index < count - 1 ? pinnedStop : undefined,
  };
  // The bulk closes skip pinned tabs (#7060); an item that would close nothing is left out.
  const closes = bulkCloseCounts(index, count, pinnedCount, pinned);
  // Every kind gets the same tab-management items (#7061); an action its kind
  // cannot do is left out, which hides the item and its gesture together.
  const can = tabMenuCapabilities(tab);
  const file = editorTabFile(tab);
  return (
    <Tab
      tab={tab}
      // Its content is rendered as this panel by the pane (#6594).
      tabPanelId={sessionTabPanelId(id)}
      {...shown}
      onActivate={() => actions.activate(id)}
      onKeyboardActivate={() => actions.keyboardActivate(id)}
      onClose={() => actions.close(id)}
      onClear={() => actions.clear(id)}
      onReset={() => actions.reset(id)}
      onSave={() => actions.save(id)}
      onOpenInEditor={() => actions.openInEditor(id)}
      onCopyToClipboard={() => actions.copyToClipboard(id)}
      onToggleHorizontalScrolling={() => actions.toggleHorizontalScrolling(id)}
      onRename={can.rename ? () => actions.rename(id) : undefined}
      onPin={() => actions.togglePinned(id)}
      onToggleMaximize={() => actions.toggleMaximize(id)}
      onCloseOthers={closes.others.close > 0 ? () => actions.closeOthers(id) : undefined}
      onCloseToRight={closes.right.close > 0 ? () => actions.closeToRight(id) : undefined}
      // "Close all" on a lone tab would only be "Close tab" again.
      onCloseAll={!alone && closes.all.close > 0 ? () => actions.closeAll(id) : undefined}
      keepsPinned={{
        others: closes.others.keepsPinned,
        right: closes.right.keepsPinned,
        all: closes.all.keepsPinned,
      }}
      onSetColor={() => actions.setColor(id)}
      onCopyPath={can.copyPath && file ? () => copyEditorTabPath(file) : undefined}
      onRevealInFileBrowser={
        can.revealInFileBrowser && file
          ? () => revealEditorTabFile(id, file, () => actions.activate(id))
          : undefined
      }
      // Explicit Disconnect is only offered when the tab holds a live
      // session to drop — closing such a tab is the destructive path this
      // action replaces. Persistent tabs (whose close merely detaches) are
      // excluded by `tabHoldsSession`.
      onDisconnect={liveSession ? () => actions.disconnect(id) : undefined}
      onSessionAction={(action) => actions.sessionAction(id, action)}
      onContextMenuOpenChange={actions.contextMenuOpenChange}
      onMoveToNewWindow={can.moveToWindow ? () => actions.moveToNewWindow(id) : undefined}
      onMoveToWindow={can.moveToWindow ? (label) => actions.moveToWindow(id, label) : undefined}
      // A lone tab's "Move to window" already moves the whole panel.
      onMovePanelToWindow={alone ? undefined : actions.movePanelToWindow}
      onMoveLeft={first ? undefined : () => actions.moveBy(id, -1)}
      onMoveRight={last ? undefined : () => actions.moveBy(id, 1)}
      moveOffReasons={moveOffReasons}
      onMoveToNewPanel={alone ? undefined : () => actions.moveToNewPanel(id)}
      onMoveToPanel={(panelId) => actions.moveToPanel(id, panelId)}
      onMoveToTabGroup={(target) => actions.moveToTabGroup(id, target)}
      onStopRecording={actions.stopRecording}
      onStopLogging={() => actions.stopLogging(id)}
      onStopAutomation={() => actions.stopAutomation(id)}
      onRunAutomation={() => actions.runAutomation(id)}
      onFocusOwningWindow={actions.focusOwningWindow}
    />
  );
});
