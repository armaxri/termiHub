import { memo } from "react";
import type { TerminalTab } from "@/types/terminal";
import type { WindowInfo } from "@/types/window";
import type { TabStatus } from "@/utils/tabStatus";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";
import type { ControllingWindow } from "@/utils/tabOwnership";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import { sessionTabPanelId } from "@/components/SplitView/paneA11y";
import { Tab } from "./Tab";
import { tabMenuCapabilities } from "./tabMenuCapabilities";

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
  save: (tabId: string) => void;
  openInEditor: (tabId: string) => void;
  copyToClipboard: (tabId: string) => void;
  toggleHorizontalScrolling: (tabId: string) => void;
  rename: (tabId: string) => void;
  closeOthers: (tabId: string) => void;
  closeToRight: (tabId: string) => void;
  setColor: (tabId: string) => void;
  disconnect: (tabId: string) => void;
  contextMenuOpenChange: (open: boolean) => void;
  moveToNewWindow: (tabId: string) => void;
  moveToWindow: (tabId: string, label: string) => void;
  moveBy: (tabId: string, delta: -1 | 1) => void;
  moveToNewPanel: (tabId: string) => void;
  moveToPanel: (tabId: string, panelId: string) => void;
  stopRecording: () => void;
  stopAutomation: (tabId: string) => void;
  focusOwningWindow: (label: string) => void;
}

interface StripTabProps {
  tab: TerminalTab;
  actions: StripTabActions;
  /** The first tab of its strip: it cannot move left. */
  first: boolean;
  /** The last tab of its strip: it cannot move right and has none to its right. */
  last: boolean;
  /** The only tab of its strip: no "Close others", no "Move to new panel". */
  alone: boolean;
  /** It holds a live session, so "Disconnect" is offered (UX-015). */
  liveSession: boolean;
  horizontalScrolling: boolean;
  isDirty: boolean;
  tabColor?: string;
  windows: WindowInfo[];
  currentWindowLabel: string | null;
  displayTitle: string;
  otherTitles: string;
  isBroadcast: boolean;
  isRecording: boolean;
  runningAutomation: RunningAutomationInfo | null;
  controlledByWindow: ControllingWindow | null;
  status?: TabStatus;
  /** The group's other panels, for "Move to panel ▸" (#6750); shared by the strip. */
  moveTargets: readonly PanelMoveTarget[];
}

/**
 * One tab of the strip (#6586): a memoised {@link Tab} bound to its id. Takes
 * only values and the shared id-based actions, so it re-renders only when
 * something about this tab changed.
 */
export const StripTab = memo(function StripTab({
  tab,
  actions,
  first,
  last,
  alone,
  liveSession,
  ...shown
}: StripTabProps) {
  const id = tab.id;
  // Every kind gets the same tab-management items (#7061); an action its kind
  // cannot do is left out, which hides the item and its gesture together.
  const can = tabMenuCapabilities(tab);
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
      onSave={() => actions.save(id)}
      onOpenInEditor={() => actions.openInEditor(id)}
      onCopyToClipboard={() => actions.copyToClipboard(id)}
      onToggleHorizontalScrolling={() => actions.toggleHorizontalScrolling(id)}
      onRename={can.rename ? () => actions.rename(id) : undefined}
      onCloseOthers={alone ? undefined : () => actions.closeOthers(id)}
      onCloseToRight={last ? undefined : () => actions.closeToRight(id)}
      onSetColor={() => actions.setColor(id)}
      // Explicit Disconnect (UX-015) is only offered when the tab holds a live
      // session to drop — closing such a tab is the destructive path this
      // action replaces. Persistent tabs (whose close merely detaches) are
      // excluded by `tabHasLiveSession`.
      onDisconnect={liveSession ? () => actions.disconnect(id) : undefined}
      onContextMenuOpenChange={actions.contextMenuOpenChange}
      onMoveToNewWindow={can.moveToWindow ? () => actions.moveToNewWindow(id) : undefined}
      onMoveToWindow={can.moveToWindow ? (label) => actions.moveToWindow(id, label) : undefined}
      onMoveLeft={first ? undefined : () => actions.moveBy(id, -1)}
      onMoveRight={last ? undefined : () => actions.moveBy(id, 1)}
      onMoveToNewPanel={alone ? undefined : () => actions.moveToNewPanel(id)}
      onMoveToPanel={(panelId) => actions.moveToPanel(id, panelId)}
      onStopRecording={actions.stopRecording}
      onStopAutomation={() => actions.stopAutomation(id)}
      onFocusOwningWindow={actions.focusOwningWindow}
    />
  );
});
