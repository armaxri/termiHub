import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { LeafPanel } from "@/types/terminal";
import { getPanelActiveSessionId } from "@/utils/panelTree";
import { useOsFileDrop } from "@/hooks/useOsFileDrop";
import { sendInputDetached } from "@/services/detachedSessionInput";
import { useAppStore } from "@/store/appStore";
import { quotePath } from "@/utils/quotePath";
import type { FileDropHighlight } from "@/components/FileList/fileListDnd";
import {
  registerTerminalFileDropTarget,
  terminalHostOf,
} from "@/components/FileList/fileTerminalDrop";

interface PaneFileDrop {
  /** Attach to the pane's terminal area — defines this pane's drop target bounds. */
  terminalAreaRef: RefObject<HTMLDivElement>;
  /** True while an OS file drag hovers over this pane. */
  isFileDragOver: boolean;
  /**
   * While a file-row drag (File browser, Transfer pane) hovers this pane:
   * `valid` when releasing types its paths here, `invalid` when refused (#8932).
   */
  rowDragOver: FileDropHighlight;
  /** Session that a drop would insert into, or null if this pane has no active terminal. */
  panelSessionId: string | null;
}

/**
 * Scopes file drag-and-drop to a single terminal pane: a path dropped onto the
 * pane is inserted into the session of the tab shown there, so each open connection
 * is its own drop target rather than the whole terminal area being one zone. The
 * same goes for a row of termiHub's own file lists from the terminal's host (#8932).
 */
export function usePaneFileDrop(panel: LeafPanel): PaneFileDrop {
  const terminalAreaRef = useRef<HTMLDivElement>(null);
  const panelSessionId = getPanelActiveSessionId(panel);
  const activeTab = panel.tabs.find((t) => t.id === panel.activeTabId);
  const activeTabId = panel.activeTabId;
  const insertText = useCallback(
    async (text: string) => {
      if (!panelSessionId || text === "") return;
      // Dropped paths are typed for the user, so a recording holds them (#5818).
      if (activeTabId) useAppStore.getState().recordInput(activeTabId, text);
      await sendInputDetached(panelSessionId, text, "dropped file paths");
    },
    [panelSessionId, activeTabId]
  );
  const handleFileDrop = useCallback(
    (paths: string[]) => insertText(paths.map(quotePath).join(" ")),
    [insertText]
  );
  const { isDragOver: isFileDragOver } = useOsFileDrop(terminalAreaRef, handleFileDrop);

  const [rowDragOver, setRowDragOver] = useState<FileDropHighlight>(null);
  const title = activeTab?.title ?? "";
  const config = activeTab?.config;
  useEffect(() => {
    const element = terminalAreaRef.current;
    if (!element || !panelSessionId) return;
    const unregister = registerTerminalFileDropTarget({
      element,
      title,
      host: terminalHostOf(config, panelSessionId),
      insert: insertText,
      setRowDragOver,
    });
    return () => {
      unregister();
      setRowDragOver(null);
    };
  }, [panelSessionId, title, config, insertText]);

  return { terminalAreaRef, isFileDragOver, rowDragOver, panelSessionId };
}
