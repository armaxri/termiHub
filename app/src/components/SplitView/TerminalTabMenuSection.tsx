import { useAppStore } from "@/store/appStore";
import { CommandMarkMenuItems } from "@/components/Terminal/CommandMarkMenuItems";
import type { CommandUnderPointer } from "@/components/Terminal/commandUnderPointer";
import { MenuSeparator } from "@/components/ui";
import { CommandOutputMenuItems } from "@/components/Terminal/CommandOutputMenuItems";
import { useTerminalRegistry } from "@/components/Terminal/TerminalRegistry";
import { TabMenuEntries, terminalTabMenuItems } from "@/components/Terminal/terminalTabMenuItems";
import { TerminalBroadcastMenuItems } from "@/components/Terminal/TerminalBroadcastMenuItems";
import {
  disconnectTab,
  runAutomationIntoTab,
  runSessionMenuAction,
  useTerminalTabMenuState,
} from "@/components/Terminal/useTerminalTabMenuState";
import { TerminalSessionMenuItems } from "@/components/Terminal/TerminalSessionMenuItems";
import type { TerminalTab } from "@/types/terminal";
import { isPinned } from "@/utils/pinnedTabs";
import { paneSessionKind, tabKindHoldsSession } from "@/utils/tabLiveSession";
import { terminalTextSizeMenuActions } from "@/services/terminalTextSize";

/** Props for {@link TerminalTabMenuSection}. */
export interface TerminalTabMenuSectionProps {
  tab: TerminalTab;
  horizontalScrolling: boolean;
  onToggleHorizontalScrolling: () => void;
  onRename: () => void;
  onSetColor: () => void;
  /** Close the tab through the shared close flow; omitted where it cannot close. */
  onClose?: () => void;
  /**
   * A marked command whose rows go into Output ▸ (#9938): the in-terminal menu
   * moves them there when a link or path under the pointer leads the menu.
   */
  outputCommand?: CommandUnderPointer | null;
}

/**
 * The tab items of a menu outside the tab strip (#7928): the tab's own item
 * list, the one its tab-strip menu renders, minus what only the strip can do
 * (`STRIP_ONLY_TAB_ITEMS`). The in-terminal context menu and the maximized
 * view's title menu (#9032) both render it. A tab that is not a terminal gets
 * the shared tab-management items its strip menu gives it (Rename, Pin,
 * Maximize / Restore panel, Set color…, Close tab), without the terminal's own;
 * a remote desktop or a file browser also keeps Disconnect and Reconnect
 * (#9542, #9550).
 * Rendered inside the open menu, so it reads the session state only then.
 */
export function TerminalTabMenuSection({
  tab,
  horizontalScrolling,
  onToggleHorizontalScrolling,
  onRename,
  onSetColor,
  onClose,
  outputCommand,
}: TerminalTabMenuSectionProps) {
  const {
    saveTerminalToFile,
    openTerminalInEditor,
    copyTerminalToClipboard,
    clearTerminal,
    resetTerminal,
  } = useTerminalRegistry();
  const setTabPinned = useAppStore((s) => s.setTabPinned);
  const toggleZoomTab = useAppStore((s) => s.toggleZoomTab);
  const maximized = useAppStore((s) => s.zoomedTabId === tab.id);
  const textSizeOverride = useAppStore((s) => s.tabTextSize[tab.id]);
  const { sessionAction, liveSession, automationRunning } = useTerminalTabMenuState(tab);
  const pinned = isPinned(tab);
  const isTerminal = tab.contentType === "terminal";
  // A remote desktop and a file browser get Disconnect and Reconnect too (#9542, #9550).
  const holdsSession = tabKindHoldsSession(tab.contentType);
  const entries = terminalTabMenuItems({
    config: tab.config,
    paneSession: paneSessionKind(tab.contentType) !== null,
    sessionAction: holdsSession ? sessionAction : null,
    onSessionAction: (action) => runSessionMenuAction(tab.id, action),
    onRename,
    onPin: () => setTabPinned(tab.id, !pinned),
    pinned,
    onToggleMaximize: () => toggleZoomTab(tab.id, tab.panelId),
    maximized,
    onEndSession: holdsSession && liveSession ? () => disconnectTab(tab.id) : undefined,
    ...(isTerminal
      ? {
          onRunAutomation: automationRunning
            ? undefined
            : () => runAutomationIntoTab(tab.id, tab.panelId),
          broadcastSection: <TerminalBroadcastMenuItems tabId={tab.id} />,
          sessionSection: <TerminalSessionMenuItems tab={tab} live={liveSession} />,
          onSave: () => saveTerminalToFile(tab.id),
          onOpenInEditor: () => openTerminalInEditor(tab.id, tab.title),
          onCopyAll: () => copyTerminalToClipboard(tab.id),
          outputSection: (
            <>
              {outputCommand && (
                <>
                  <MenuSeparator />
                  <CommandMarkMenuItems
                    {...outputCommand}
                    testIdPrefix="terminal-context"
                    inOutputMenu
                  />
                </>
              )}
              <CommandOutputMenuItems tabId={tab.id} />
            </>
          ),
          onClear: () => clearTerminal(tab.id),
          onReset: () => resetTerminal(tab.id),
          ...terminalTextSizeMenuActions(tab.id, textSizeOverride),
          horizontalScrolling,
          onToggleHorizontalScrolling,
        }
      : {}),
    onSetColor,
    onClose,
  });
  return <TabMenuEntries entries={entries} />;
}
