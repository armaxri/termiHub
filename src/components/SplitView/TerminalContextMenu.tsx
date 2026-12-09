import React, { useCallback, useRef, useState } from "react";
import {
  ArrowRightLeft,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Eraser,
  FileDown,
  Palette,
  Pencil,
  Search,
  SquareSplitHorizontal,
  SquareSplitVertical,
  TextSelect,
} from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useTerminalRegistry } from "@/components/Terminal/TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import {
  toast,
  useModalPortalContainer,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
} from "@/components/ui";
import { isWindows } from "@/utils/platform";
import { useTerminalRightClickRouting } from "./terminalRightClick";
import { SerialLineMenuItems } from "@/components/Terminal/SerialLineMenuItems";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Copy a terminal selection to the OS clipboard, clearing the selection only
 * once the write succeeds. A failed clipboard IPC must not silently drop the
 * selection and let the user believe they copied (FEC-018) — it is surfaced via
 * `reportError` with the caught error, matching the other copy paths
 * ({@link reportCopySelectionFailure} raises the toast).
 */
export async function copyTerminalSelection(
  selection: string,
  deps: {
    writeClipboard: (text: string) => Promise<void>;
    clearSelection: () => void;
    reportError: (err: unknown) => void;
  }
): Promise<void> {
  try {
    await deps.writeClipboard(selection);
    deps.clearSelection();
  } catch (err) {
    deps.reportError(err);
  }
}

/** The toast for a failed terminal selection copy (#7012). */
export function reportCopySelectionFailure(err: unknown): void {
  toast.failure({ title: "Couldn't copy selection", reason: err });
}

/**
 * Whether a terminal right-click runs Quick Copy/Paste instead of opening the
 * context menu: only when the user opted in, or by platform default on Windows
 * (conhost convention). macOS and Linux default to the context menu (MT-UI-26).
 */
export function useTerminalQuickActionMode(): boolean {
  const rightClickBehavior = useProjectedSettings().rightClickBehavior;
  return rightClickBehavior === "quickAction" || (!rightClickBehavior && isWindows());
}

/** Props for {@link TerminalContextMenu}. */
export interface TerminalContextMenuProps {
  /** The terminal tab this surface wraps. */
  tabId: string;
  /** Run Quick Copy/Paste on right-click instead of opening the menu. */
  quickAction: boolean;
  /** `data-testid` of the context-menu trigger wrapping the terminal. */
  triggerTestId: string;
  /** Class of the element wrapping the terminal. */
  className: string;
  /** Whether horizontal scrolling is on for this tab. */
  horizontalScrolling: boolean;
  onToggleHorizontalScrolling: () => void;
  onRename: () => void;
  onSetColor: () => void;
  /**
   * The panel holding this terminal. When given, the menu offers Split right /
   * Split down, which make this panel active and split it. The zoom overlay
   * omits it: splitting the layout behind a zoomed terminal is not visible.
   */
  panelId?: string;
  /**
   * The session of a connected, direct serial tab (#6753): the menu then has
   * the serial section (Send break, DTR, RTS, Pulse DTR).
   */
  serialSessionId?: string | null;
  /** The terminal (search bar + slot). */
  children: React.ReactNode;
}

/**
 * The right-click surface of a terminal (#4915): the terminal context menu
 * (Copy selection / Paste / Select all; Find… / Copy all / Save to file… /
 * Clear terminal; Split right / Split down; Rename… / Set color… / Horizontal
 * scrolling), or Quick Copy/Paste when that is the configured behaviour. Each
 * row with a keyboard action shows its current accelerator, so the menu teaches
 * the faster path and follows a rebinding (#6524). Used by the in-panel terminal and the zoom overlay so
 * both offer the same menu. With app mouse reporting on, a plain right-click
 * belongs to the app and Shift+right-click to termiHub (#3801).
 */
export function TerminalContextMenu({
  tabId,
  quickAction,
  triggerTestId,
  className,
  horizontalScrolling,
  onToggleHorizontalScrolling,
  onRename,
  onSetColor,
  panelId,
  serialSessionId,
  children,
}: TerminalContextMenuProps) {
  const {
    clearTerminal,
    saveTerminalToFile,
    copyTerminalToClipboard,
    getTerminalSelection,
    clearTerminalSelection,
    copySelectionToClipboard,
    pasteToTerminal,
    selectAllInTerminal,
    isMouseReportingActive,
  } = useTerminalRegistry();
  const setTerminalSearchVisible = useAppStore((s) => s.setTerminalSearchVisible);
  const setActivePanel = useAppStore((s) => s.setActivePanel);
  const splitPanel = useAppStore((s) => s.splitPanel);
  // Find… opens the search bar, which focuses its own field; the menu must not
  // pull focus back to the terminal as it closes.
  const keepFocusOnCloseRef = useRef(false);

  const handleSplit = useCallback(
    (direction: "horizontal" | "vertical") => {
      if (!panelId) return;
      // splitPanel acts on the active panel; the right-clicked one may not be it.
      setActivePanel(panelId);
      splitPanel(direction);
    },
    [panelId, setActivePanel, splitPanel]
  );
  const rightClickRouting = useTerminalRightClickRouting(isMouseReportingActive);
  // Inside the zoom overlay the menu must portal into the dialog, which disables
  // pointer events outside its content (#1868); elsewhere this is null (body).
  const portalContainer = useModalPortalContainer();
  const [menuSelection, setMenuSelection] = useState<string | null>(null);

  // Capture selection BEFORE right-click modifies it (xterm auto-selects word on right-click)
  const preRightClickSelectionRef = useRef<string | null>(null);

  // Guard against a re-entrant / doubled contextmenu gesture. When termiHub is
  // viewed over Windows Remote Desktop (mstsc, the OS session-remoting — NOT
  // termiHub's own RDP connection type) a single right-click can deliver the
  // contextmenu event more than once, each firing a paste (#2595 remote-desktop
  // follow-up). Defense-in-depth alongside the per-tab paste debounce in
  // TerminalRegistry: while a right-click paste is in flight, a second
  // contextmenu for the same gesture is ignored until it settles.
  const quickActionPastingRef = useRef(false);

  const captureSelectionBeforeRightClick = useCallback(
    (e: React.PointerEvent) => {
      if (e.button === 2) {
        preRightClickSelectionRef.current = getTerminalSelection(tabId) ?? null;
      }
    },
    [getTerminalSelection, tabId]
  );

  const handleQuickAction = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const selection = preRightClickSelectionRef.current;
      preRightClickSelectionRef.current = null;
      // The app enabled mouse reporting and xterm already forwarded this
      // right-click to it: acting on it too double-handles it — Claude Code
      // pastes on right-click itself, so the clipboard landed twice (#3801).
      if (!rightClickRouting.claimRightClick(e, tabId)) return;
      if (selection) {
        void copyTerminalSelection(selection, {
          writeClipboard,
          clearSelection: () => clearTerminalSelection(tabId),
          reportError: reportCopySelectionFailure,
        });
      } else {
        if (quickActionPastingRef.current) return;
        quickActionPastingRef.current = true;
        clearTerminalSelection(tabId);
        void Promise.resolve(pasteToTerminal(tabId)).finally(() => {
          quickActionPastingRef.current = false;
        });
      }
    },
    [clearTerminalSelection, pasteToTerminal, rightClickRouting, tabId]
  );

  if (quickAction) {
    return (
      <div
        className={className}
        onPointerDownCapture={captureSelectionBeforeRightClick}
        onMouseDownCapture={(e) => rightClickRouting.onMouseDownCapture(e, tabId)}
        onContextMenu={handleQuickAction}
      >
        {children}
      </div>
    );
  }

  return (
    <ContextMenuRoot
      onOpenChange={(open) => {
        if (open) setMenuSelection(getTerminalSelection(tabId) ?? null);
      }}
    >
      <ContextMenuTrigger
        asChild
        // Preventing default before Radix's own handler keeps the menu
        // closed when the right-click belongs to the app (#3801).
        onContextMenu={(e) => rightClickRouting.claimRightClick(e, tabId)}
      >
        <div
          data-testid={triggerTestId}
          onMouseDownCapture={(e) => rightClickRouting.onMouseDownCapture(e, tabId)}
          className={className}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        container={portalContainer}
        onCloseAutoFocus={(e) => {
          if (keepFocusOnCloseRef.current) {
            keepFocusOnCloseRef.current = false;
            e.preventDefault();
          }
        }}
      >
        {/* Mounted only while open, so each opening reads the current bindings. */}
        {menuSelection && (
          <MenuItem
            icon={<Copy size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("copy")}
            onSelect={() => copySelectionToClipboard(tabId)}
            data-testid="terminal-context-copy-selection"
          >
            Copy selection
          </MenuItem>
        )}
        <MenuItem
          icon={<ClipboardPaste size={ICON_SIZE.sm} />}
          shortcut={getActionAccelerator("paste")}
          onSelect={() => pasteToTerminal(tabId)}
          data-testid="terminal-context-paste"
        >
          Paste
        </MenuItem>
        <MenuItem
          icon={<TextSelect size={ICON_SIZE.sm} />}
          shortcut={getActionAccelerator("select-all")}
          onSelect={() => selectAllInTerminal(tabId)}
          data-testid="terminal-context-select-all"
        >
          Select all
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Search size={ICON_SIZE.sm} />}
          shortcut={getActionAccelerator("find-in-terminal")}
          onSelect={() => {
            // The search bar pre-fills a single-line selection on open (#6527).
            keepFocusOnCloseRef.current = true;
            setTerminalSearchVisible(tabId, true);
          }}
          data-testid="terminal-context-find"
        >
          Find…
        </MenuItem>
        <MenuItem
          icon={<ClipboardCopy size={ICON_SIZE.sm} />}
          onSelect={() => copyTerminalToClipboard(tabId)}
          data-testid="terminal-context-copy-all"
        >
          Copy all
        </MenuItem>
        <MenuItem
          icon={<FileDown size={ICON_SIZE.sm} />}
          onSelect={() => saveTerminalToFile(tabId)}
          data-testid="terminal-context-save"
        >
          Save to file…
        </MenuItem>
        <MenuItem
          icon={<Eraser size={ICON_SIZE.sm} />}
          shortcut={getActionAccelerator("clear-terminal")}
          onSelect={() => clearTerminal(tabId)}
          data-testid="terminal-context-clear"
        >
          Clear terminal
        </MenuItem>
        {serialSessionId && (
          <SerialLineMenuItems
            tab={{ id: tabId, sessionId: serialSessionId }}
            testIdPrefix="terminal-context"
          />
        )}
        {panelId && (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<SquareSplitHorizontal size={ICON_SIZE.sm} />}
              shortcut={getActionAccelerator("split-right")}
              onSelect={() => handleSplit("horizontal")}
              data-testid="terminal-context-split-right"
            >
              Split right
            </MenuItem>
            <MenuItem
              icon={<SquareSplitVertical size={ICON_SIZE.sm} />}
              shortcut={getActionAccelerator("split-down")}
              onSelect={() => handleSplit("vertical")}
              data-testid="terminal-context-split-down"
            >
              Split down
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuItem
          icon={<Pencil size={ICON_SIZE.sm} />}
          onSelect={onRename}
          data-testid="tab-context-rename"
        >
          Rename…
        </MenuItem>
        <MenuItem icon={<Palette size={ICON_SIZE.sm} />} onSelect={onSetColor}>
          Set color…
        </MenuItem>
        <MenuCheckboxItem checked={horizontalScrolling} onSelect={onToggleHorizontalScrolling}>
          <MenuItemIndicator>
            <Check size={ICON_SIZE.sm} />
          </MenuItemIndicator>
          <ArrowRightLeft size={ICON_SIZE.sm} /> Horizontal scrolling
        </MenuCheckboxItem>
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
