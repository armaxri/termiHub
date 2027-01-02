import { useCallback, useRef, useState } from "react";
import { CommandOutputMenuItems } from "./CommandOutputMenuItems";
import { useSortable } from "@dnd-kit/sortable";
import { sortableTransform } from "@/components/ui/sortableTransform";
import { pointerDragAttributes } from "@/components/ui/dragAttributes";
import { sessionTabId } from "@/components/SplitView/paneA11y";
import {
  X,
  Settings as SettingsIcon,
  FileEdit,
  SquarePen,
  FileText,
  Puzzle,
  Columns2,
  AppWindow,
  LayoutGrid,
  Pin,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { TerminalTab } from "@/types/terminal";
import { isPinned, pinnedTabStem } from "@/utils/pinnedTabs";
import { withActionAccelerator } from "@/services/keybindings";
import { networkToolIcon } from "@/components/NetworkTools/networkToolIcon";
import { serviceKindIcon, type ServiceKindType } from "@/utils/serviceKindIcons";
import { TabStatus } from "@/utils/tabStatus";
import { paneSessionKind, tabKindHoldsSession } from "@/utils/tabLiveSession";
import type { SessionEndKind } from "./dropCopy";
import { TabConnectionIcon } from "./TabConnectionIcon";
import { TabStatusMark } from "./TabStatusMark";
import { TabActivityMark } from "./TabActivityMark";
import { TAB_ACTIVITY_LABELS, type TabActivity } from "./tabActivity";
import { STATUS_LABELS } from "./tabStatusIcons";
// Re-exported for the tab list and the tests, which read them from here.
export { STATUS_ICON, STATUS_LABELS } from "./tabStatusIcons";
import {
  Badge,
  Tooltip,
  TooltipLines,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  InlineRenameInput,
  MenuAfterCloseContext,
  MenuItem,
  useMenuAfterClose,
  type InlineRenameInputProps,
} from "@/components/ui";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";
import { TabAutomationBadge } from "./TabAutomationBadge";
import { TabRecordingBadge } from "@/components/Recording/TabRecordingBadge";
import { TabTextSizeBadge } from "./TabTextSizeBadge";
import { BroadcastRoleBadge } from "./BroadcastRoleBadge";
import { TerminalBroadcastMenuItems } from "./TerminalBroadcastMenuItems";
import { TerminalSessionMenuItems } from "./TerminalSessionMenuItems";
import type { BroadcastCue } from "@/utils/broadcastRole";
import { useAppStore } from "@/store/appStore";
import { terminalTextSizeMenuActions } from "@/services/terminalTextSize";
import type { SessionLogInfo } from "@/store/sessionLoggingState";
import { TabLoggingBadge } from "./TabLoggingBadge";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import { isUnencryptedSession } from "@/utils/unencryptedSession";
import { UnencryptedBadge } from "@/components/UnencryptedBadge";
import { tabTooltipTitle } from "@/utils/tabTitleTruncation";
import { TabTitle } from "./TabTitle";
import { editorTabFile } from "./tabMenuCapabilities";
import { editorTabTooltip } from "./editorTabFile";
import { TabManagementMove, type MoveOffReasons } from "./TabManagementMenu";
import type { TabGroupChoice, TabGroupMoveTarget } from "@/utils/tabGroupMove";
import {
  TabMenuEntries,
  terminalTabMenuItems,
  type SessionMenuAction,
} from "./terminalTabMenuItems";
import { serviceTabLabel, useServiceTabKind, useServiceTabState } from "./serviceTabState";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { takenOverTabLabel, takenOverTabTooltip } from "./takenOverCopy";

/**
 * The icon of a non-terminal tab by content type (settings, editors, network
 * tools, …), or `null` for a tab that shows its connection icon instead.
 * Shared with the tab-list menu (#6393).
 */
export function nonTerminalTabIcon(
  contentType: TerminalTab["contentType"],
  networkTool?: NonNullable<TerminalTab["networkDiagnosticMeta"]>["tool"],
  serviceKind?: ServiceKindType,
  deletedConnection = false
): LucideIcon | null {
  // Every tool tab gets its own icon, never the terminal's `>_` (#6479).
  if (contentType === "network-diagnostic") return networkToolIcon(networkTool);
  if (contentType === "workspace-editor") return LayoutGrid;
  // A deleted saved connection's placeholder (#8957) shows the broken link; an
  // unavailable agent's keeps its connection icon, as any failed session (#9386).
  if (contentType === "agent-error") {
    return deletedConnection ? MEANING_ICONS.connectionGone : null;
  }
  return contentType === "settings"
    ? SettingsIcon
    : contentType === "log-viewer"
      ? FileText
      : contentType === "editor"
        ? FileEdit
        : contentType === "connection-editor"
          ? SquarePen
          : contentType === "tunnel-editor" || contentType === "server-editor"
            ? // Its service's kind, as its row and New ▾ entry draw it (#8198).
              serviceKindIcon(serviceKind)
            : contentType === "plugin-detail"
              ? Puzzle
              : contentType === "transfer-view"
                ? Columns2
                : null;
}

interface TabProps {
  tab: TerminalTab;
  /**
   * The DOM id of the tabpanel this tab controls (#6594). Unset when the tab is
   * shown without its panel, so `aria-controls` never points at nothing.
   */
  tabPanelId?: string;
  /** Select this tab (mouse click; also Enter/Space unless `onKeyboardActivate` is set). */
  onActivate: () => void;
  /**
   * Select this tab from the keyboard (Enter/Space, #5182). Lets the strip also
   * move focus into the activated tab's content. Falls back to `onActivate`.
   */
  onKeyboardActivate?: () => void;
  onClose: () => void;
  onClear?: () => void;
  onReset?: () => void;
  onSave?: () => void;
  onOpenInEditor?: () => void;
  onCopyToClipboard?: () => void;
  horizontalScrolling?: boolean;
  onToggleHorizontalScrolling?: () => void;
  isDirty?: boolean;
  tabColor?: string;
  onRename?: () => void;
  /** Close the panel's other tabs (#6161); absent when there are none. */
  onCloseOthers?: () => void;
  /** Close the panel's tabs right of this one (#6161); absent when there are none. */
  onCloseToRight?: () => void;
  /** Close every unpinned tab of the panel (#7060); absent when there are none. */
  onCloseAll?: () => void;
  /** Pinned tabs each bulk close leaves open, for the menu's hints (#7060). */
  keepsPinned?: { others?: number; right?: number; all?: number };
  /** Pin or unpin the tab (#7060); the menu item follows `tab.pinned`. */
  onPin?: () => void;
  /** Maximize the tab over the window, or restore it (#8864). */
  onToggleMaximize?: () => void;
  onSetColor?: () => void;
  /**
   * Disconnect the tab's live backend session while keeping the tab open in a
   * reconnectable state. Provided only for terminal tabs that currently
   * hold a live session; when omitted, the "Disconnect" item is hidden.
   */
  onDisconnect?: () => void;
  /**
   * What the menu offers at the top for an ended, dropped or failed terminal
   * session (#7928): Reconnect, Restart or Start new shell. `null` while live.
   */
  sessionAction?: SessionMenuAction | null;
  /** Run {@link sessionAction}, as the session-end strip's button does. */
  onSessionAction?: (action: SessionMenuAction) => void;
  /** Per-tab connection status; drives the status dot. `undefined` hides the dot. */
  status?: TabStatus;
  /**
   * How an ended session ended (#8279): the mark draws the session-end
   * notice's icon for the same cause.
   */
  endKind?: SessionEndKind;
  /**
   * The status in words, for the dot's name and tooltip, when the mark's own
   * word does not say it: a reconnecting remote desktop reads "Reconnecting"
   * under the connecting mark (#7112). Defaults to the mark's word.
   */
  statusLabel?: string;
  /**
   * Output or a bell this tab got while it was not shown (#8360): a calm dot
   * or the ringing bell beside the title, which goes once the tab is shown.
   * `undefined` draws nothing; the shown tab never has one.
   */
  activity?: TabActivity;
  /**
   * This tab's part in the active broadcast (#1957, #9114), from the shared
   * role decision. A member shows its role badge next to the title (source,
   * target, or target not connected), visible even while the tab is inactive.
   * `undefined` or the `none` role draws nothing.
   */
  broadcast?: BroadcastCue;
  /**
   * Set while an automation (a macro or a workflow) is typing into this tab
   * (#5818, slice 5). Shows the one "running automation" badge, distinct in
   * icon and colour from the broadcast badge, with the name and progress.
   * `null`/`undefined` hides it.
   */
  runningAutomation?: RunningAutomationInfo | null;
  /** What is typed into this tab is recorded (#5818, slice 8). */
  isRecording?: boolean;
  /** Stop the recording from its badge; the menus read the store (#9750). */
  onStopRecording?: () => void;
  /**
   * The session's output is logged to a file (#8817): its transcript, or
   * `null` while the file is not known yet. `undefined` while not logging.
   */
  logging?: SessionLogInfo | null;
  /** Stop logging from the badge; the menus read the store (#9750). */
  onStopLogging?: () => void;
  /** Stop the running automation on this tab (the badge and the context menu). */
  onStopAutomation?: () => void;
  /** Open the run picker aimed at this terminal (#7159); terminal tabs only. */
  onRunAutomation?: () => void;
  /**
   * The window that currently controls this tab's session, when it is a
   * *different* window than the one rendering the tab (#2872).
   * When set, a persistent badge is shown explaining that resize is
   * disabled here; clicking it focuses the owning window. Null/undefined in
   * single-window mode or when this window owns the session.
   */
  controlledByWindow?: { label: string; name: string } | null;
  /** Bring the controlling window to the foreground (#2872). */
  onFocusOwningWindow?: (label: string) => void;
  /**
   * Title to display, disambiguated when two editor tabs share a basename
   * (#1640). Falls back to `tab.title` when omitted.
   */
  displayTitle?: string;
  /**
   * The host of an editor tab's remote file (#9234), named in its tooltip
   * after the path. Omitted for a local file and every other kind.
   */
  fileHost?: string;
  /**
   * The agent an agent connection editor tab is on (#10234), named in its
   * tooltip. Omitted for every other kind.
   */
  editorAgentName?: string;
  /** Put an editor tab's file path on the clipboard (#9234); editor tabs only. */
  onCopyPath?: () => void;
  /** Show an editor tab's file in the file browser (#9234); editor tabs only. */
  onRevealInFileBrowser?: () => void;
  /**
   * The panel's other tab titles, joined with "\n": a narrow tab keeps the
   * shortest end of its title that tells it apart from them (#6403 review).
   */
  otherTitles?: string;
  /**
   * All currently-open native windows (#1901), used to populate the
   * "Move to window ▸" picker. Empty until the context menu opens and the list
   * is fetched.
   */
  windows?: WindowInfo[];
  /** Runtime label of the window this tab renders in (the "current" window). */
  currentWindowLabel?: string | null;
  /** Refresh the window list — fired when the tab context menu opens (#1901). */
  onContextMenuOpenChange?: (open: boolean) => void;
  /** Tear this tab out into a brand-new window (#1901). */
  onMoveToNewWindow?: () => void;
  /** Move this tab into an existing window addressed by `label` (#1901). */
  onMoveToWindow?: (label: string) => void;
  /** Move every tab of this tab's panel to a window (#8685); omitted when alone. */
  onMovePanelToWindow?: (target: MoveWindowTarget) => void;
  /**
   * Move the tab one place left in its strip — the keyboard/menu alternative to
   * dragging it (#4329). Omitted on the first tab, which disables the item.
   */
  onMoveLeft?: () => void;
  /** Move the tab one place right (#4329). Omitted on the last tab. */
  onMoveRight?: () => void;
  /** Why a left-out move is off (#9752): the pinned boundary; omitted, first / last. */
  moveOffReasons?: MoveOffReasons;
  /** Split the tab out into a new panel (#4329). Omitted when it is alone in its panel. */
  onMoveToNewPanel?: () => void;
  /**
   * The group's other panels, for "Move to panel ▸" (#6750). Empty or omitted
   * with one panel, which hides the submenu.
   */
  moveTargets?: readonly PanelMoveTarget[];
  /** Move the tab into the existing panel `panelId` (#6750). */
  onMoveToPanel?: (panelId: string) => void;
  /** The window's other tab groups, for "Move to tab group ▸" (#9418). */
  tabGroupTargets?: readonly TabGroupChoice[];
  /** Move the tab to another or a new tab group (#9418). */
  onMoveToTabGroup?: (target: TabGroupMoveTarget) => void;
  /**
   * The inline rename field while the tab is being renamed (#7929): F2,
   * double-click and the menu's Rename turn the title into it.
   */
  rename?: InlineRenameInputProps;
}

/**
 * What a pinned tab's pin says (#8364): that it is pinned and how to unpin
 * it, with the pin shortcut as the user has bound it.
 */
export function pinnedTabHint(): string {
  return withActionAccelerator("Pinned. Unpin from the tab menu", "toggle-pin-tab");
}

/**
 * A pinned tab's tooltip (#8364): its full name, its state and how to unpin
 * it, one per line, so a compact pinned tab that shows only a stem still says
 * all of it.
 */
export function pinnedTabTooltip(name: string, stateLabel: string | undefined): string {
  return [name, stateLabel, pinnedTabHint()].filter(Boolean).join("\n");
}

/**
 * Whether the pointer at `target` rests on something inside `tab` that has
 * hover help of its own (#9751): the ×, the pin, a badge, the ∞. Each wraps
 * itself in the shared `Tooltip` (or a menu trigger), which marks it with
 * Radix's `data-state`; the tab's own tooltip then stays shut, so one hover
 * shows one tooltip.
 */
export function ownTooltipUnder(target: EventTarget | null, tab: Element): boolean {
  if (!(target instanceof Element)) return false;
  const owner = target.closest("[data-state]");
  return owner !== null && owner !== tab && tab.contains(owner);
}

/**
 * A tab's tooltip lines (#9751): its full title (with a serial port, an
 * editor's path and host, an unsaved note), then its state and unseen
 * activity, then how to unpin a pinned tab.
 */
export function tabTooltipLines(
  title: string,
  state: string | undefined,
  pinned: boolean
): string[] {
  const text = pinned ? pinnedTabTooltip(title, state) : [title, state].filter(Boolean).join("\n");
  return text.split("\n").filter((line) => line.trim() !== "");
}

export function Tab({
  tab,
  tabPanelId,
  onActivate,
  onKeyboardActivate,
  onClose,
  onClear,
  onReset,
  onSave,
  onOpenInEditor,
  onCopyToClipboard,
  horizontalScrolling,
  onToggleHorizontalScrolling,
  isDirty,
  tabColor,
  onRename,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  keepsPinned,
  onPin,
  onToggleMaximize,
  onSetColor,
  onDisconnect,
  sessionAction,
  onSessionAction,
  status,
  endKind,
  statusLabel: statusLabelProp,
  activity,
  broadcast,
  isRecording,
  onStopRecording,
  logging,
  onStopLogging,
  runningAutomation,
  onStopAutomation,
  onRunAutomation,
  controlledByWindow,
  onFocusOwningWindow,
  displayTitle,
  fileHost,
  editorAgentName,
  onCopyPath,
  onRevealInFileBrowser,
  otherTitles,
  windows = [],
  currentWindowLabel = null,
  onContextMenuOpenChange,
  onMoveToNewWindow,
  onMoveToWindow,
  onMovePanelToWindow,
  onMoveLeft,
  moveOffReasons,
  onMoveRight,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
  tabGroupTargets,
  onMoveToTabGroup,
  rename,
}: TabProps) {
  const shownTitle = displayTitle ?? tab.title;
  // The tab's tooltip always carries the full title (#5557) — the title is
  // truncated only when the strip is full — plus a serial tab's port (#5827),
  // and spells out what the grey dirty dot means, which a dot alone cannot.
  // An editor tab names where its file is: the full path, and the host of a
  // remote file (#9234).
  const editorFile = editorTabFile(tab);
  const fullTitle = editorFile
    ? editorTabTooltip(shownTitle, editorFile, fileHost)
    : tabTooltipTitle(shownTitle, tab.config, editorAgentName);
  const tabTooltip = isDirty ? `${fullTitle} (unsaved changes)` : fullTitle;
  // Middle truncation (#5827, #6403): the title asks the tab to stay wide
  // enough for its first word and its shortest distinguishing tail.
  const [titleFloor, setTitleFloor] = useState(0);
  // A duplicate counter's width (#6736): the tab is that much wider than its
  // twin, so both cut the name the same way.
  const [titleReserve, setTitleReserve] = useState(0);
  const onTitleFloor = useCallback((floor: number, reserve: number) => {
    setTitleFloor(floor);
    setTitleReserve(reserve);
  }, []);
  // Under reduced motion the connecting glyph is static (#4039), so a steady
  // text label beside it carries the "still connecting" signal instead.
  const reducedMotion = usePrefersReducedMotion();
  // The menus' Rename opens the field once the menu has closed (#7929).
  const afterClose = useMenuAfterClose();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    data: { panelId: tab.panelId, type: "tab" },
    // A tab being renamed does not drag: the pointer selects its text.
    disabled: rename !== undefined,
  });

  const style = {
    transform: sortableTransform(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
    ...(tabColor ? { borderLeft: `3px solid ${tabColor}` } : {}),
    // A full strip's tabs share its width (#6410): `--tab-fill-width` (set on
    // the strip, see `useTabStripOverflow`) raises every tab's minimum.
    ...(titleFloor > 0 || titleReserve > 0
      ? {
          minWidth: `calc(max(var(--tab-min-width), min(${titleFloor}px, var(--tab-max-width)), var(--tab-fill-width)) + ${titleReserve}px)`,
          maxWidth: `calc(var(--tab-max-width) + ${titleReserve}px)`,
        }
      : {}),
  };

  const serviceKind = useServiceTabKind(tab);
  const NonTerminalIcon = nonTerminalTabIcon(
    tab.contentType,
    tab.networkDiagnosticMeta?.tool,
    serviceKind,
    !!tab.agentErrorMeta?.deletedConnection
  );
  const isTerminalTab = tab.contentType === "terminal";
  const holdsSession = tabKindHoldsSession(tab.contentType);
  // A text size override (#8835): its Reset item and the tab's size badge.
  const textSizeOverride = useAppStore((s) => (isTerminalTab ? s.tabTextSize[tab.id] : undefined));
  // A saved tunnel's or file server's tab shows its service's state (#6777),
  // with the terminal tabs' marks, and says it in its accessible name.
  const serviceState = useServiceTabState(tab);
  const shownStatus = status ?? serviceState?.status;
  const statusLabel =
    shownStatus && (statusLabelProp ?? serviceState?.word ?? STATUS_LABELS[shownStatus]);
  const pinned = isPinned(tab);
  // The shown tab's output is in view: it never carries the mark (#8360).
  const shownActivity = tab.isActive ? undefined : activity;
  // The tab's one tooltip (#9751): its full title, its state (an unavailable
  // agent's placeholder says why it has no session, #9386), its unseen
  // activity, and a pinned tab's hint (#8364). The status and activity marks
  // inside the tab have no tooltip of their own; this one names them.
  const tooltipLines = tabTooltipLines(
    tabTooltip,
    [statusLabel, shownActivity && TAB_ACTIVITY_LABELS[shownActivity]].filter(Boolean).join(", ") ||
      undefined,
    pinned
  );
  // Opened by the pointer resting on the tab body only: never over the ×, the
  // pin or a badge, which show their own (#9751), and not on keyboard focus,
  // where the tab's accessible name already says its name and state.
  const [tipOpen, setTipOpen] = useState(false);
  const pointerOnBody = useRef(false);
  const onTipOpenChange = useCallback((next: boolean) => {
    setTipOpen(next && pointerOnBody.current);
  }, []);
  const pinHint = pinned ? pinnedTabHint() : "";
  // A compact pinned tab's short label (#8364): only shown while the pinned
  // group is icon-only (TabBar.css), so crowded pinned tabs differ.
  const stem = pinned ? pinnedTabStem(shownTitle, otherTitles ? otherTitles.split("\n") : []) : "";
  const tabLabel = serviceState
    ? serviceTabLabel(shownTitle, serviceState) +
      (isDirty ? ", unsaved changes" : "") +
      (pinned ? ", pinned" : "")
    : undefined;

  // Keyboard handling on the focused tab itself (`e.target === e.currentTarget`,
  // no modifiers), so keys typed inside a descendant are never swallowed:
  // - Enter/Space activate it (#5182) — the WAI-ARIA tabs pattern with manual
  //   activation: arrows (TabBar) only move focus. The tab strip's drag setup
  //   has no keyboard sensor (`ui/dndSetup`, #8589), so these keys are not a
  //   drag gesture; they stop here so they never reach the terminal or a
  //   global shortcut handler.
  // - Delete/Backspace close it: the close glyph is a pointer-only
  //   affordance (a nested button inside `role="tab"` is invalid), so this goes
  //   through the same guarded path as the X.
  // - Shift+F10 / the ContextMenu key open its context menu (#5182), which
  //   WKWebView does not do natively.
  // - F2 renames it in place (#7929), as every named item does.
  // The dnd-kit keyboard listener still runs for every other key.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const onTabItself = e.target === e.currentTarget;
    if (onTabItself && isContextMenuShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      openContextMenuFromKeyboard(e.currentTarget);
      return;
    }
    const plain = onTabItself && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (plain && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      e.stopPropagation();
      (onKeyboardActivate ?? onActivate)();
      return;
    }
    if (plain && e.key === "F2" && onRename) {
      e.preventDefault();
      e.stopPropagation();
      onRename();
      return;
    }
    if (plain && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    listeners?.onKeyDown?.(e);
  };
  const focusOwningWindowItem = controlledByWindow && (
    <MenuItem
      onSelect={() => onFocusOwningWindow?.(controlledByWindow.label)}
      data-testid="tab-context-focus-owning-window"
    >
      <AppWindow size={ICON_SIZE.sm} /> Focus {controlledByWindow.name}
    </MenuItem>
  );

  const tabElement = (
    <div
      ref={setNodeRef}
      style={style}
      className={`tab ${tab.isActive ? "tab--active" : ""}${pinned ? " tab--pinned" : ""}${rename ? " tab--renaming" : ""}`}
      onClick={onActivate}
      onAuxClick={(e) => {
        // Middle-click closes the tab (routes through the same live-session
        // confirmation as the X button).
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      // Double-click renames, as in the menu (#6161).
      onDoubleClick={onRename ? () => onRename() : undefined}
      onPointerOver={(e) => {
        const own = ownTooltipUnder(e.target, e.currentTarget);
        pointerOnBody.current = !own;
        if (own) setTipOpen(false);
      }}
      onPointerLeave={() => {
        pointerOnBody.current = false;
      }}
      // The tooltip's text, where the system harness reads it without hovering.
      data-tooltip={tooltipLines.join("\n")}
      data-testid={`tab-${tab.id}`}
      data-title-floor={titleFloor > 0 ? titleFloor : undefined}
      data-title-reserve={titleReserve > 0 ? titleReserve : undefined}
      {...pointerDragAttributes(attributes)}
      {...listeners}
      // Tablist semantics (#2071): override dnd-kit's default `role="button"` /
      // `tabIndex={0}` so each tab is announced as a selectable tab and the tab
      // strip uses a single roving tab stop (only the active tab is Tab-reachable;
      // ArrowLeft/Right/Home/End move focus — handled by TabBar). These must come
      // after the dnd-kit spreads to take precedence.
      role="tab"
      id={sessionTabId(tab.id)}
      aria-controls={tabPanelId}
      aria-selected={tab.isActive}
      aria-label={tabLabel}
      tabIndex={tab.isActive ? 0 : -1}
      aria-keyshortcuts={onRename ? "Enter Space F2 Delete" : "Enter Space Delete"}
      onKeyDown={handleKeyDown}
    >
      {NonTerminalIcon ? (
        <NonTerminalIcon
          size={ICON_SIZE.sm}
          className="tab__icon"
          data-testid={`tab-icon-${tab.id}`}
        />
      ) : (
        <TabConnectionIcon tab={tab} size={ICON_SIZE.sm} className="tab__icon" />
      )}
      {shownStatus && statusLabel && (
        <TabStatusMark
          status={shownStatus}
          endKind={endKind}
          label={statusLabel}
          tooltip={false}
          testId={`tab-state-dot-${tab.id}`}
        />
      )}
      {shownStatus === "connecting" && reducedMotion && (
        <span className="tab__state-label" aria-hidden data-testid={`tab-state-label-${tab.id}`}>
          {statusLabelProp ?? serviceState?.word ?? connectionStateHeading("connecting")}
        </span>
      )}
      {stem && !rename && (
        <span className="tab__stem" aria-hidden data-testid={`tab-stem-${tab.id}`}>
          {stem}
        </span>
      )}
      {rename ? (
        <InlineRenameInput {...rename} testId={`tab-rename-input-${tab.id}`} />
      ) : (
        <TabTitle
          title={shownTitle}
          tabId={tab.id}
          otherTitles={otherTitles}
          onFloorChange={onTitleFloor}
        />
      )}
      {/* Unsaved changes (#8442): the asterisk from the meaning map, in the
          slot a terminal tab's activity mark takes, never a dot like it. */}
      {isDirty && (
        <Tooltip content="Unsaved changes" side="bottom">
          <span
            className="tab__unsaved"
            role="img"
            aria-label="Unsaved changes"
            data-testid={`tab-unsaved-${tab.id}`}
          >
            <MEANING_ICONS.unsavedChanges size={ICON_SIZE.xs} aria-hidden />
          </span>
        </Tooltip>
      )}
      {/* The shown tab's output is in view: it never carries the mark. */}
      {shownActivity && (
        <TabActivityMark
          activity={shownActivity}
          tooltip={false}
          testId={`tab-activity-${tab.id}`}
        />
      )}
      {broadcast && (
        <BroadcastRoleBadge
          cue={broadcast}
          className="tab__broadcast-badge"
          testId={`tab-broadcast-badge-${tab.id}`}
        />
      )}
      {isTerminalTab && <TabTextSizeBadge tabId={tab.id} />}
      {isRecording && <TabRecordingBadge tabId={tab.id} onStop={onStopRecording} />}
      {logging !== undefined && (
        <TabLoggingBadge tabId={tab.id} transcript={logging} onStop={onStopLogging} />
      )}
      {runningAutomation && (
        <TabAutomationBadge tabId={tab.id} info={runningAutomation} onStop={onStopAutomation} />
      )}
      {controlledByWindow && (
        <Tooltip content={takenOverTabTooltip(controlledByWindow.name)} side="bottom">
          {/* Not a nested button: a labelled image inside the tab,
              clickable with the pointer; keyboard users reach "Focus <window>"
              through the tab's context menu. */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut on a labelled image inside role="tab" (no nested control); keyboard users use the tab's context menu (Focus the window) */}
          <span
            className="tab__controlled-badge"
            role="img"
            onClick={(e) => {
              e.stopPropagation();
              onFocusOwningWindow?.(controlledByWindow.label);
            }}
            aria-label={takenOverTabLabel(controlledByWindow.name)}
            data-testid={`tab-controlled-badge-${tab.id}`}
          >
            <AppWindow size={ICON_SIZE.xs} aria-hidden />
          </span>
        </Tooltip>
      )}
      {/* Persistence marker (#2099). The ∞ is shown ONLY on agent persistent
          shells — sessions that live on the remote agent and survive closing
          termiHub and restarting this machine. Agent-backed tabs are the ones
          opened as a `remote-session`. Every other connection type is
          multi-instance and dies with the window, so it carries no marker. */}
      {tab.persistentConnectionId && tab.config?.type === "remote-session" && (
        <Tooltip
          content="Background session — lives on the agent and survives closing termiHub and restarting this machine."
          side="bottom"
        >
          <span
            className="tab__persistent-badge"
            role="img"
            aria-label="Background session"
            data-testid={`tab-persistent-badge-${tab.id}`}
          >
            <span aria-hidden>∞</span>
          </span>
        </Tooltip>
      )}
      {/* A word, so the shared badge (#9674, #9751). */}
      {tab.spawned && (
        <Tooltip content="Spawned container" side="bottom">
          <Badge tone="info" className="tab__spawned" data-testid={`tab-spawned-badge-${tab.id}`}>
            Spawned
          </Badge>
        </Tooltip>
      )}
      {/* Unencrypted marker (#5749): a telnet session sends everything,
          passwords included, in clear text. Icon-only in the tab (#5827) so
          it never takes the room the name needs; the status bar keeps the
          text badge. */}
      {isTerminalTab && isUnencryptedSession(tab.config) && (
        <UnencryptedBadge
          compact
          className="tab__unencrypted-badge"
          data-testid={`tab-unencrypted-badge-${tab.id}`}
        />
      )}
      {/* A pinned tab (#7060) shows a pin where the close X goes: it is not
          closed by a stray click. Close tab in the menu, a middle-click,
          Delete and the close shortcut still close it. The pin is a labelled
          image, so the tab's name says it is pinned. */}
      {/* Being renamed, the field's own Save and Cancel take the close's place. */}
      {rename ? null : pinned ? (
        <Tooltip content={pinHint} side="bottom">
          <span
            className="tab__pin"
            role="img"
            aria-label="Pinned"
            data-testid={`tab-pin-${tab.id}`}
          >
            <Pin size={ICON_SIZE.xs} aria-hidden />
          </span>
        </Tooltip>
      ) : (
        /* Pointer-only close glyph. A focusable button nested in
          `role="tab"` is invalid and folded its label into the tab's name, so
          it is hidden from assistive tech; keyboard users close the focused
          tab with Delete/Backspace or the "Close tab" context-menu item
          (Shift+F10 / ContextMenu key). */
        <Tooltip content="Close" side="bottom">
          <span
            className="tab__close ui-hit-target"
            aria-hidden
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            data-testid={`tab-close-${tab.id}`}
          >
            <X size={ICON_SIZE.sm} />
          </span>
        </Tooltip>
      )}
    </div>
  );

  // One item list for every tab kind (#7061) and for both of a terminal's
  // menus (#7928): the shared tab-management items around a terminal's own.
  const menuEntries = terminalTabMenuItems({
    config: tab.config,
    paneSession: paneSessionKind(tab.contentType) !== null,
    // A remote desktop and a file browser get Disconnect and Reconnect too (#9542, #9550).
    sessionAction: holdsSession ? (sessionAction ?? null) : null,
    onSessionAction,
    onRename,
    onPin,
    pinned,
    onStopAutomation: runningAutomation ? onStopAutomation : undefined,
    onRunAutomation: isTerminalTab && !runningAutomation ? onRunAutomation : undefined,
    broadcastSection: isTerminalTab ? <TerminalBroadcastMenuItems tabId={tab.id} /> : undefined,
    // Logging and recording act on this tab (#9750); a live session is one it can end.
    sessionSection: isTerminalTab ? (
      <TerminalSessionMenuItems tab={tab} live={!!onDisconnect} />
    ) : undefined,
    onEndSession: holdsSession ? onDisconnect : undefined,
    onToggleMaximize,
    onRevealInFileBrowser,
    onCopyPath,
    moveSection: (
      <TabManagementMove
        onMoveLeft={onMoveLeft}
        onMoveRight={onMoveRight}
        moveOffReasons={moveOffReasons}
        onMoveToNewPanel={onMoveToNewPanel}
        moveTargets={moveTargets}
        onMoveToPanel={onMoveToPanel}
        tabGroupTargets={tabGroupTargets}
        onMoveToTabGroup={onMoveToTabGroup}
        onMoveToNewWindow={onMoveToNewWindow}
        onMoveToWindow={onMoveToWindow}
        onMovePanelToWindow={onMovePanelToWindow}
        windows={windows}
        currentWindowLabel={currentWindowLabel}
      />
    ),
    ...(isTerminalTab
      ? {
          onSave: () => onSave?.(),
          onOpenInEditor: () => onOpenInEditor?.(),
          onCopyAll: () => onCopyToClipboard?.(),
          outputSection: <CommandOutputMenuItems tabId={tab.id} />,
          onClear: () => onClear?.(),
          onReset: () => onReset?.(),
          ...terminalTextSizeMenuActions(tab.id, textSizeOverride),
          horizontalScrolling,
          onToggleHorizontalScrolling: () => onToggleHorizontalScrolling?.(),
        }
      : {}),
    onSetColor,
    focusWindowItem: focusOwningWindowItem || undefined,
    onClose,
    onCloseOthers,
    onCloseToRight,
    onCloseAll,
    keepsPinned,
  });

  return (
    <MenuAfterCloseContext.Provider value={afterClose}>
      <ContextMenuRoot onOpenChange={(open) => onContextMenuOpenChange?.(open)}>
        {/* No menu on a tab being renamed: a right-click edits the text. */}
        {/* The tab's own tooltip (#9751), the shared one: none while it is
            being renamed, where the field takes the pointer. */}
        <Tooltip
          content={<TooltipLines lines={tooltipLines} />}
          side="bottom"
          closeOnLeave
          open={tipOpen}
          onOpenChange={onTipOpenChange}
          disabled={rename !== undefined}
        >
          <ContextMenuTrigger asChild disabled={rename !== undefined}>
            {tabElement}
          </ContextMenuTrigger>
        </Tooltip>
        <ContextMenuContent onCloseAutoFocus={afterClose.onCloseAutoFocus}>
          <TabMenuEntries entries={menuEntries} />
        </ContextMenuContent>
      </ContextMenuRoot>
    </MenuAfterCloseContext.Provider>
  );
}
