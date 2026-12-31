import React, { useCallback, useRef, useState } from "react";
import {
  ClipboardPaste,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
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
import { actionLabel } from "@/services/actionLabel";
import { splitActivePanel } from "@/services/panelFocus";
import {
  toast,
  useModalPortalContainer,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuAfterCloseContext,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  useMenuAfterClose,
} from "@/components/ui";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { isWindows } from "@/utils/platform";
import { fireAndForget } from "@/utils/frontendLog";
import {
  activateTerminalFileLink,
  activateTerminalLink,
  getHoveredTerminalLink,
  linkOpenModifierLabel,
  type HoveredTerminalLink,
} from "@/components/Terminal/terminalLinks";
import { revealTerminalFileTarget } from "@/components/Terminal/terminalPathLinks";
import {
  COPY_PATH_LABEL,
  REVEAL_IN_FILE_BROWSER_LABEL,
} from "@/components/Terminal/terminalTabMenuItems";
import { useTerminalRightClickRouting } from "./terminalRightClick";
import { SerialLineMenuItems } from "@/components/Terminal/SerialLineMenuItems";
import { TelnetMenuItems } from "@/components/Terminal/TelnetMenuItems";
import { isTelnetTerminalTab, useBreakAgents } from "@/services/sendBreak";
import type { TerminalTab } from "@/types/terminal";
import { TerminalTabMenuSection } from "./TerminalTabMenuSection";

import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  copyTerminalSelection,
  reportCopySelectionFailure,
} from "@/components/Terminal/terminalClipboardFeedback";
import { usePanelSplitRefusal } from "./usePanelSplitRefusal";
import { MergePanelMenuItem } from "./MergePanelMenuItem";
import { useInputPauseReason } from "@/components/Terminal/useInputPauseReason";
import { CommandMarkMenuItems } from "@/components/Terminal/CommandMarkMenuItems";
import {
  commandUnderPointer,
  type CommandUnderPointer,
} from "@/components/Terminal/commandUnderPointer";
import { inputPausedReasonText } from "@/components/Terminal/inputReady";

/** Why Copy selection is off: nothing is selected (#9864). */
const COPY_OFF_REASON = "Select text to copy";

// Re-exported for the callers that import them from here (#7012).
export { copyTerminalSelection, reportCopySelectionFailure };

/**
 * Copy a terminal link's address (its whole target, also when the link wraps
 * over several rows) to the clipboard and say so (#8494).
 */
export async function copyTerminalLinkAddress(uri: string, what = "link address"): Promise<void> {
  try {
    await writeClipboard(uri);
  } catch (err) {
    toast.failure({ title: `Couldn't copy the ${what}`, reason: err });
    return;
  }
  // toast-policy: no-in-place-surface — the address is on the clipboard
  toast.success(`Copied the ${what}`);
}

/** The submenu row a file path's Reveal and Copy path fold into (#9938). */
const PATH_SUBMENU_LABEL = "Path";

/**
 * The rows a link under the pointer adds to the terminal menu (#8494, #8834):
 * Open link / Copy link address for a web link; Open file, then "Path ▸"
 * holding Reveal in file browser and Copy path, for a file (#9938); Reveal in
 * file browser and Copy path for a folder (#8872).
 *
 * A file's three rows used to stand on their own, and with a selection or a
 * marked command the menu no longer fit the minimum window whole (#8978).
 * Open file, the action a path is there for, stays one click away (and
 * Cmd/Ctrl+click opens it without the menu); the two rows about where the file
 * lies share one submenu row. A link's and a folder's two rows already fit.
 */
function TerminalLinkMenuItems({ link }: { link: HoveredTerminalLink }) {
  const file = link.file;
  const isFolder = file?.kind === "dir";
  const reveal = file && (
    <MenuItem
      icon={<FolderOpen size={ICON_SIZE.sm} />}
      onSelect={() => revealTerminalFileTarget(file)}
      data-testid="terminal-context-reveal-in-file-browser"
    >
      {REVEAL_IN_FILE_BROWSER_LABEL}
    </MenuItem>
  );
  const copy = (
    <MenuItem
      icon={<Copy size={ICON_SIZE.sm} />}
      onSelect={() =>
        void copyTerminalLinkAddress(file ? file.path : link.uri, file ? "path" : "link address")
      }
      data-testid={file ? "terminal-context-copy-path" : "terminal-context-copy-link"}
    >
      {file ? COPY_PATH_LABEL : "Copy link address"}
    </MenuItem>
  );
  const PathIcon = MEANING_ICONS.copyPath;
  return (
    <>
      {!isFolder && (
        <MenuItem
          icon={file ? <FileText size={ICON_SIZE.sm} /> : <ExternalLink size={ICON_SIZE.sm} />}
          onSelect={() =>
            file
              ? activateTerminalFileLink(file)
              : fireAndForget(
                  activateTerminalLink(link.uri, link.text),
                  "open terminal link from menu"
                )
          }
          // The faster path, as other rows show their key (#9864).
          shortcut={`${linkOpenModifierLabel()}+click`}
          data-testid={file ? "terminal-context-open-file" : "terminal-context-open-link"}
        >
          {file ? "Open file" : "Open link"}
        </MenuItem>
      )}
      {file && !isFolder ? (
        <MenuSub>
          <MenuSubTrigger
            icon={<PathIcon size={ICON_SIZE.sm} />}
            data-testid="terminal-context-path"
          >
            {PATH_SUBMENU_LABEL}
          </MenuSubTrigger>
          <MenuSubContent sideOffset={4} data-testid="terminal-context-path-submenu">
            {reveal}
            {copy}
          </MenuSubContent>
        </MenuSub>
      ) : (
        <>
          {reveal}
          {copy}
        </>
      )}
      <MenuSeparator />
    </>
  );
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

/**
 * Where a menu opened from the keyboard (Menu key / Shift+F10) appears when the
 * event carries no point inside the terminal (#9859): at the focused element
 * (xterm keeps its input field at the text cursor), else the terminal's
 * top-left corner. Returns null when the event's own point is inside.
 */
export function keyboardMenuPoint(
  trigger: HTMLElement,
  event: { clientX: number; clientY: number }
): { x: number; y: number } | null {
  const box = trigger.getBoundingClientRect();
  const inside =
    event.clientX >= box.left &&
    event.clientX <= box.right &&
    event.clientY >= box.top &&
    event.clientY <= box.bottom &&
    !(event.clientX === 0 && event.clientY === 0);
  if (inside) return null;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== trigger && trigger.contains(focused)) {
    const at = focused.getBoundingClientRect();
    return { x: at.left, y: at.bottom };
  }
  return { x: box.left, y: box.top };
}

/** Props for {@link TerminalContextMenu}. */
export interface TerminalContextMenuProps {
  /** The id of the terminal tab this surface wraps. */
  tabId: string;
  /** The terminal tab this surface wraps; its tab items come from its item list (#7928). */
  tab: TerminalTab;
  /** Close the tab through the shared close flow (#5189). */
  onClose?: () => void;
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
 * (Open link / Copy link address when the right-click lands on a link, #8494,
 * or Open file / Reveal in file browser / Copy path on a file path, #8834,
 * #8872;
 * Copy selection / Paste / Select all / Find…; the serial line items, or a
 * telnet tab's Send break and Are you there (#9546, #9570); Split
 * right / Split down; then the tab's own item list, the one its tab menu shows,
 * #7928), or Quick Copy/Paste when that is the configured behaviour. Each row
 * with a keyboard action shows its current accelerator, so the menu teaches
 * the faster path and follows a rebinding (#6524). Used by the in-panel
 * terminal and the zoom overlay so both offer the same menu. With app mouse reporting on, a plain right-click
 * belongs to the app and Shift+right-click to termiHub (#3801).
 *
 * Quick Copy/Paste (the Windows default) always leaves a route to the menu
 * (#9859): Shift+right-click and a right-click on a link or path open it, and
 * so does the keyboard context-menu key / Shift+F10, which never pastes.
 */
export function TerminalContextMenu({
  tabId,
  tab,
  onClose,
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
    getTerminalSelection,
    clearTerminalSelection,
    copySelectionToClipboard,
    pasteToTerminal,
    selectAllInTerminal,
    isMouseReportingActive,
    getTerminalHandles,
  } = useTerminalRegistry();
  const openTerminalSearch = useAppStore((s) => s.openTerminalSearch);
  const setActivePanel = useAppStore((s) => s.setActivePanel);
  // An agent-hosted telnet tab has the telnet rows while its agent can send them (#9568).
  const breakAgents = useBreakAgents();
  // Find… opens the search bar, which focuses its own field; the menu must not
  // pull focus back to the terminal as it closes.
  // The tab items' Rename opens the field once the menu has closed (#7929).
  const afterClose = useMenuAfterClose();
  const keepFocusOnCloseRef = useRef(false);
  // Paste is off while the terminal takes no input, and says why (#9117).
  const inputPause = useInputPauseReason(tabId);
  // A split this panel is too small for is off and says why (#9034).
  const splitRightRefusal = usePanelSplitRefusal(panelId, "horizontal");
  const splitDownRefusal = usePanelSplitRefusal(panelId, "vertical");
  const pasteOffReason = inputPause ? inputPausedReasonText(inputPause) : null;

  const handleSplit = useCallback(
    (direction: "horizontal" | "vertical") => {
      if (!panelId) return;
      // The split acts on the active panel; the right-clicked one may not be it.
      setActivePanel(panelId);
      // Focus moves into the new panel (#8592): the menu must not pull it back
      // to the terminal as it closes. A blocked split leaves the usual return.
      keepFocusOnCloseRef.current = splitActivePanel(direction);
    },
    [panelId, setActivePanel]
  );
  const rightClickRouting = useTerminalRightClickRouting(isMouseReportingActive);
  // Inside the zoom overlay the menu must portal into the dialog, which disables
  // pointer events outside its content (#1868); elsewhere this is null (body).
  const portalContainer = useModalPortalContainer();
  const [menuSelection, setMenuSelection] = useState<string | null>(null);
  // The link under the pointer when the menu opened (#8494): Open link and
  // Copy link address act on it.
  const [menuLink, setMenuLink] = useState<HoveredTerminalLink | null>(null);
  // The marked command the right-click landed in (#9862): its Copy output and
  // Select output rows lead the menu.
  const pointerYRef = useRef<number | null>(null);
  const [menuCommand, setMenuCommand] = useState<CommandUnderPointer | null>(null);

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
      if (e.button === 2 || (e.button === 0 && e.ctrlKey)) {
        preRightClickSelectionRef.current = getTerminalSelection(tabId) ?? null;
      }
    },
    [getTerminalSelection, tabId]
  );

  const runQuickAction = useCallback(
    (selection: string | null) => {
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
    [clearTerminalSelection, pasteToTerminal, tabId]
  );

  // Runs before Radix's own handler; preventing default keeps the menu closed.
  const handleTriggerContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const selection = preRightClickSelectionRef.current;
      preRightClickSelectionRef.current = null;
      // The app enabled mouse reporting and xterm already forwarded this
      // right-click to it: acting on it too double-handles it — Claude Code
      // pastes on right-click itself, so the clipboard landed twice (#3801).
      pointerYRef.current = null;
      const gesture = rightClickRouting.claimRightClick(e, tabId);
      if (!gesture) return;
      if (gesture === "keyboard") {
        // The Menu key never pastes; it opens the menu (#9859).
        const point = keyboardMenuPoint(e.currentTarget, e);
        if (point) {
          Object.defineProperty(e, "clientX", { value: point.x });
          Object.defineProperty(e, "clientY", { value: point.y });
        }
        // The command rows (#9862) follow where the menu opens: the text
        // cursor's row for the Menu key, the pointer's row for a right-click.
        pointerYRef.current = e.clientY;
        return;
      }
      pointerYRef.current = e.clientY;
      // Quick Copy/Paste on a plain right-click. Shift+right-click and a
      // right-click on a link or path open the menu instead (#9859).
      if (quickAction && !e.shiftKey && !getHoveredTerminalLink(tabId)) {
        e.preventDefault();
        runQuickAction(selection);
      }
    },
    [quickAction, rightClickRouting, runQuickAction, tabId]
  );

  return (
    <MenuAfterCloseContext.Provider value={afterClose}>
      <ContextMenuRoot
        onOpenChange={(open) => {
          if (open) {
            setMenuSelection(getTerminalSelection(tabId) ?? null);
            setMenuLink(getHoveredTerminalLink(tabId));
            const y = pointerYRef.current;
            setMenuCommand(
              y === null ? null : commandUnderPointer(tabId, getTerminalHandles(tabId)?.xterm, y)
            );
          }
        }}
      >
        <ContextMenuTrigger
          asChild
          // Preventing default before Radix's own handler keeps the menu
          // closed when the right-click belongs to the app (#3801) or runs
          // Quick Copy/Paste.
          onContextMenu={handleTriggerContextMenu}
        >
          <div
            data-testid={triggerTestId}
            onPointerDownCapture={captureSelectionBeforeRightClick}
            onMouseDownCapture={(e) => rightClickRouting.onMouseDownCapture(e, tabId)}
            className={className}
          >
            {children}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          container={portalContainer}
          onCloseAutoFocus={(e) => {
            afterClose.onCloseAutoFocus(e);
            if (keepFocusOnCloseRef.current) {
              keepFocusOnCloseRef.current = false;
              e.preventDefault();
            }
          }}
        >
          {/* Mounted only while open, so each opening reads the current bindings. */}
          {menuLink && <TerminalLinkMenuItems link={menuLink} />}
          {/* The command's rows lead the menu (#9862), unless a link or path
              under the pointer leads it: then they move into Output ▸, so the
              menu still fits the minimum window whole (#9938). */}
          {menuCommand && !menuLink && (
            <>
              <CommandMarkMenuItems {...menuCommand} testIdPrefix="terminal-context" />
              <MenuSeparator />
            </>
          )}
          {/* The first general row (#9864), after any link or command rows:
              off with a reason without a selection, as Paste is while input is
              paused. Under a link, path or marked command the menu already
              leads with that row's own copy, so the off row is left out: with
              it the menu no longer fits the minimum window whole (#8978). */}
          {(menuSelection || (!menuLink && !menuCommand)) && (
            <MenuItem
              icon={<Copy size={ICON_SIZE.sm} />}
              shortcut={getActionAccelerator("copy")}
              onSelect={() => copySelectionToClipboard(tabId)}
              disabledReason={menuSelection ? null : COPY_OFF_REASON}
              description={menuSelection ? undefined : COPY_OFF_REASON}
              data-testid="terminal-context-copy-selection"
            >
              {actionLabel("copy")}
            </MenuItem>
          )}
          <MenuItem
            icon={<ClipboardPaste size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("paste")}
            onSelect={() => pasteToTerminal(tabId)}
            // Off while input is paused, saying why (#9117), as Split does.
            disabledReason={pasteOffReason}
            description={pasteOffReason ?? undefined}
            data-testid="terminal-context-paste"
          >
            {actionLabel("paste")}
          </MenuItem>
          <MenuItem
            icon={<TextSelect size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("select-all")}
            onSelect={() => selectAllInTerminal(tabId)}
            data-testid="terminal-context-select-all"
          >
            {actionLabel("select-all")}
          </MenuItem>
          <MenuItem
            icon={<Search size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("find-in-terminal")}
            onSelect={() => {
              // The search bar pre-fills a single-line selection on open (#6527),
              // and an already open bar takes focus again (#9457).
              keepFocusOnCloseRef.current = true;
              openTerminalSearch(tabId);
            }}
            data-testid="terminal-context-find"
          >
            {actionLabel("find-in-terminal")}
          </MenuItem>
          {serialSessionId && (
            <SerialLineMenuItems
              tab={{ id: tabId, sessionId: serialSessionId }}
              testIdPrefix="terminal-context"
            />
          )}
          {isTelnetTerminalTab(tab, breakAgents) && (
            <TelnetMenuItems
              tab={{ id: tabId, sessionId: tab.sessionId }}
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
                disabledReason={splitRightRefusal}
                description={splitRightRefusal ?? undefined}
                data-testid="terminal-context-split-right"
              >
                {actionLabel("split-right")}
              </MenuItem>
              <MenuItem
                icon={<SquareSplitVertical size={ICON_SIZE.sm} />}
                shortcut={getActionAccelerator("split-down")}
                onSelect={() => handleSplit("vertical")}
                disabledReason={splitDownRefusal}
                description={splitDownRefusal ?? undefined}
                data-testid="terminal-context-split-down"
              >
                {actionLabel("split-down")}
              </MenuItem>
              <MergePanelMenuItem panelId={panelId} />
            </>
          )}
          <MenuSeparator />
          <TerminalTabMenuSection
            tab={tab}
            horizontalScrolling={horizontalScrolling}
            onToggleHorizontalScrolling={onToggleHorizontalScrolling}
            onRename={onRename}
            onSetColor={onSetColor}
            onClose={onClose}
            outputCommand={menuLink ? menuCommand : null}
          />
        </ContextMenuContent>
      </ContextMenuRoot>
    </MenuAfterCloseContext.Provider>
  );
}
