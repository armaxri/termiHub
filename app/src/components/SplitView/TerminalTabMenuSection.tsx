import { useAppStore } from "@/store/appStore";
import { useTerminalRegistry } from "@/components/Terminal/TerminalRegistry";
import { TabMenuEntries, terminalTabMenuItems } from "@/components/Terminal/terminalTabMenuItems";
import {
  runAutomationIntoTab,
  runSessionMenuAction,
  useTerminalTabMenuState,
} from "@/components/Terminal/useTerminalTabMenuState";
import type { TerminalTab } from "@/types/terminal";
import { isPinned } from "@/utils/pinnedTabs";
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
}

/**
 * The tab items of the in-terminal context menu (#7928): the tab's own item
 * list, the one its tab-strip menu renders, minus what only the strip can do.
 * Rendered inside the open menu, so it reads the session state only then.
 */
export function TerminalTabMenuSection({
  tab,
  horizontalScrolling,
  onToggleHorizontalScrolling,
  onRename,
  onSetColor,
  onClose,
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
  const disconnectTerminal = useAppStore((s) => s.disconnectTerminal);
  const textSizeOverride = useAppStore((s) => s.tabTextSize[tab.id]);
  const { sessionAction, liveSession, automationRunning } = useTerminalTabMenuState(tab);
  const pinned = isPinned(tab);
  const entries = terminalTabMenuItems({
    config: tab.config,
    sessionAction,
    onSessionAction: (action) => runSessionMenuAction(tab.id, action),
    onRename,
    onPin: () => setTabPinned(tab.id, !pinned),
    pinned,
    onRunAutomation: automationRunning
      ? undefined
      : () => runAutomationIntoTab(tab.id, tab.panelId),
    onEndSession: liveSession ? () => disconnectTerminal(tab.id) : undefined,
    onToggleMaximize: () => toggleZoomTab(tab.id, tab.panelId),
    maximized,
    onSave: () => saveTerminalToFile(tab.id),
    onOpenInEditor: () => openTerminalInEditor(tab.id, tab.title),
    onCopyAll: () => copyTerminalToClipboard(tab.id),
    onClear: () => clearTerminal(tab.id),
    onReset: () => resetTerminal(tab.id),
    ...terminalTextSizeMenuActions(tab.id, textSizeOverride),
    horizontalScrolling,
    onToggleHorizontalScrolling,
    onSetColor,
    onClose,
  });
  return <TabMenuEntries entries={entries} />;
}
