import { useCallback, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { sessionTabId } from "@/components/SplitView/paneA11y";
import {
  X,
  Settings as SettingsIcon,
  FileEdit,
  SquarePen,
  FileText,
  ArrowLeftRight,
  FolderUp,
  Puzzle,
  Columns2,
  Eraser,
  FileDown,
  ClipboardCopy,
  ArrowRightLeft,
  Check,
  Palette,
  Pencil,
  FileSearch,
  ExternalLink,
  AppWindow,
  Plus,
  Radio,
  Circle,
  LoaderCircle,
  TriangleAlert,
  Unplug,
  MonitorX,
  ArrowLeft,
  ArrowRight,
  CircleDashed,
  CheckCircle2,
  CircleHelp,
  CircleStop,
  SquareSplitHorizontal,
  LayoutGrid,
  ServerCrash,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { TerminalTab } from "@/types/terminal";
import { networkToolIcon } from "@/components/NetworkTools/networkToolIcon";
import { TabStatus } from "@/utils/tabStatus";
import { TabConnectionIcon } from "./TabConnectionIcon";
import {
  Tooltip,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import { buildWindowPickerEntries, hasOtherWindows, tabCountHint } from "@/utils/windowPicker";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";
import { TabAutomationBadge } from "./TabAutomationBadge";
import { TabRecordingBadge } from "@/components/Recording/TabRecordingBadge";
import { isContextMenuShortcut, openContextMenuFromKeyboard } from "@/utils/contextMenuKey";
import { isUnencryptedSession } from "@/utils/unencryptedSession";
import { UnencryptedBadge } from "@/components/UnencryptedBadge";
import { tabTooltipTitle } from "@/utils/tabTitleTruncation";
import { TabTitle } from "./TabTitle";
import { serviceTabLabel, useServiceTabState } from "./serviceTabState";
import { connectionStateHeading, connectionStateWord } from "@/utils/connectionStateCopy";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Human-readable label for each connection status, used as the dot's tooltip.
 * The connection states take the one wording (#6159): a session that dropped
 * or was ended reads "Session ended".
 */
export const STATUS_LABELS: Record<TabStatus, string> = {
  connecting: connectionStateWord("connecting"),
  starting: "Waiting for the shell's first prompt",
  connected: connectionStateWord("connected"),
  failed: connectionStateWord("failed"),
  disconnected: connectionStateWord("ended"),
  exited: "Process exited",
  evicted: "Taken over by another desktop",
  finished: "Finished",
  checking: "Checking the agent…",
  unknown: "Agent setup outcome unknown",
};

/**
 * A distinct icon shape per status (UX-014). The status indicator was previously
 * a colour-only dot, legible only on hover — failing the WCAG "use of colour"
 * criterion and unclear at a glance. Each state now has its own silhouette
 * (filled disc / spinner / warning triangle / unplugged) so it is distinguishable
 * without relying on colour or a tooltip; colour and the persistent `aria-label`
 * remain as redundant cues.
 */
export const STATUS_ICON: Record<TabStatus, LucideIcon> = {
  connecting: LoaderCircle,
  starting: CircleDashed,
  connected: Circle,
  failed: TriangleAlert,
  disconnected: Unplug,
  // A process that exited is no lost connection (#5955): a neutral stop sign.
  exited: CircleStop,
  evicted: MonitorX,
  finished: CheckCircle2,
  checking: CircleDashed,
  unknown: CircleHelp,
};

/**
 * The icon of a non-terminal tab by content type (settings, editors, network
 * tools, …), or `null` for a tab that shows its connection icon instead.
 * Shared with the tab-list menu (#6393).
 */
export function nonTerminalTabIcon(
  contentType: TerminalTab["contentType"],
  networkTool?: NonNullable<TerminalTab["networkDiagnosticMeta"]>["tool"]
): LucideIcon | null {
  // Every tool tab gets its own icon, never the terminal's `>_` (#6479).
  if (contentType === "network-diagnostic") return networkToolIcon(networkTool);
  if (contentType === "workspace-editor") return LayoutGrid;
  if (contentType === "agent-error") return ServerCrash;
  return contentType === "settings"
    ? SettingsIcon
    : contentType === "log-viewer"
      ? FileText
      : contentType === "editor"
        ? FileEdit
        : contentType === "connection-editor"
          ? SquarePen
          : contentType === "tunnel-editor"
            ? ArrowLeftRight
            : contentType === "server-editor"
              ? FolderUp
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
  onSetColor?: () => void;
  /**
   * Disconnect the tab's live backend session while keeping the tab open in a
   * reconnectable state (UX-015). Provided only for terminal tabs that currently
   * hold a live session; when omitted, the "Disconnect" item is hidden.
   */
  onDisconnect?: () => void;
  /** Per-tab connection status; drives the status dot. `undefined` hides the dot. */
  status?: TabStatus;
  /**
   * Whether this tab participates in the active broadcast session (#1957). When
   * true a Radio badge is shown next to the title, visible even while the tab is
   * inactive so participation is always at a glance.
   */
  isBroadcast?: boolean;
  /**
   * Set while an automation (a macro or a workflow) is typing into this tab
   * (#5818, slice 5). Shows the one "running automation" badge, distinct in
   * icon and colour from the broadcast badge, with the name and progress.
   * `null`/`undefined` hides it.
   */
  runningAutomation?: RunningAutomationInfo | null;
  /** What is typed into this tab is recorded (#5818, slice 8). */
  isRecording?: boolean;
  /** Stop the recording (the badge and the context menu). */
  onStopRecording?: () => void;
  /** Stop the running automation on this tab (the badge and the context menu). */
  onStopAutomation?: () => void;
  /**
   * The window that currently controls this tab's session, when it is a
   * *different* window than the one rendering the tab (#2872, follow-up to
   * SM-026). When set, a persistent badge is shown explaining that resize is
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
  /**
   * Move the tab one place left in its strip — the keyboard/menu alternative to
   * dragging it (#4329). Omitted on the first tab, which disables the item.
   */
  onMoveLeft?: () => void;
  /** Move the tab one place right (#4329). Omitted on the last tab. */
  onMoveRight?: () => void;
  /** Split the tab out into a new panel (#4329). Omitted when it is alone in its panel. */
  onMoveToNewPanel?: () => void;
  /**
   * The group's other panels, for "Move to panel ▸" (#6750). Empty or omitted
   * with one panel, which hides the submenu.
   */
  moveTargets?: readonly PanelMoveTarget[];
  /** Move the tab into the existing panel `panelId` (#6750). */
  onMoveToPanel?: (panelId: string) => void;
}

/** Context-menu items that reorder or split out a tab without dragging it (#4329, #6750). */
function TabMoveItems({
  onMoveLeft,
  onMoveRight,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
}: Pick<
  TabProps,
  "onMoveLeft" | "onMoveRight" | "onMoveToNewPanel" | "moveTargets" | "onMoveToPanel"
>) {
  return (
    <>
      <MenuItem
        disabled={!onMoveLeft}
        onSelect={() => onMoveLeft?.()}
        data-testid="tab-context-move-left"
      >
        <ArrowLeft size={ICON_SIZE.sm} /> Move left
      </MenuItem>
      <MenuItem
        disabled={!onMoveRight}
        onSelect={() => onMoveRight?.()}
        data-testid="tab-context-move-right"
      >
        <ArrowRight size={ICON_SIZE.sm} /> Move right
      </MenuItem>
      {onMoveToNewPanel && (
        <MenuItem onSelect={() => onMoveToNewPanel()} data-testid="tab-context-move-new-panel">
          <SquareSplitHorizontal size={ICON_SIZE.sm} /> Move to new panel
        </MenuItem>
      )}
      {moveTargets && moveTargets.length > 0 && onMoveToPanel && (
        <MenuSub>
          <MenuSubTrigger data-testid="tab-context-move-panel">
            <LayoutGrid size={ICON_SIZE.sm} /> Move to panel
          </MenuSubTrigger>
          <MenuSubContent data-testid="tab-context-move-panel-submenu">
            {moveTargets.map((target) => (
              <MenuItem
                key={target.panelId}
                onSelect={() => onMoveToPanel(target.panelId)}
                data-testid={`tab-context-move-panel-${target.panelId}`}
              >
                <LayoutGrid size={ICON_SIZE.sm} /> {target.place}
                {target.activeTitle && <span className="ui-menu__hint">{target.activeTitle}</span>}
              </MenuItem>
            ))}
          </MenuSubContent>
        </MenuSub>
      )}
    </>
  );
}

export function Tab({
  tab,
  tabPanelId,
  onActivate,
  onKeyboardActivate,
  onClose,
  onClear,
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
  onSetColor,
  onDisconnect,
  status,
  isBroadcast,
  isRecording,
  onStopRecording,
  runningAutomation,
  onStopAutomation,
  controlledByWindow,
  onFocusOwningWindow,
  displayTitle,
  otherTitles,
  windows = [],
  currentWindowLabel = null,
  onContextMenuOpenChange,
  onMoveToNewWindow,
  onMoveToWindow,
  onMoveLeft,
  onMoveRight,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
}: TabProps) {
  const moveItems = (
    <TabMoveItems
      onMoveLeft={onMoveLeft}
      onMoveRight={onMoveRight}
      onMoveToNewPanel={onMoveToNewPanel}
      moveTargets={moveTargets}
      onMoveToPanel={onMoveToPanel}
    />
  );
  const shownTitle = displayTitle ?? tab.title;
  // The tab's tooltip always carries the full title (#5557) — the title is
  // truncated only when the strip is full — plus a serial tab's port (#5827),
  // and spells out what the grey dirty dot means, which a dot alone cannot.
  const fullTitle = tabTooltipTitle(shownTitle, tab.config);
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
  const pickerEntries = buildWindowPickerEntries(windows, currentWindowLabel);
  const showMoveToExisting = hasOtherWindows(windows, currentWindowLabel);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    data: { panelId: tab.panelId, type: "tab" },
  });

  const style = {
    transform: CSS.Transform.toString(transform),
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

  const NonTerminalIcon = nonTerminalTabIcon(tab.contentType, tab.networkDiagnosticMeta?.tool);
  const isTerminalTab = tab.contentType === "terminal";
  // A saved tunnel's or file server's tab shows its service's state (#6777),
  // with the terminal tabs' marks, and says it in its accessible name.
  const serviceState = useServiceTabState(tab);
  const shownStatus = status ?? serviceState?.status;
  const statusLabel = shownStatus && (serviceState?.word ?? STATUS_LABELS[shownStatus]);
  const tabLabel = serviceState
    ? serviceTabLabel(shownTitle, serviceState) + (isDirty ? ", unsaved changes" : "")
    : undefined;

  // Keyboard handling on the focused tab itself (`e.target === e.currentTarget`,
  // no modifiers), so keys typed inside a descendant are never swallowed:
  // - Enter/Space activate it (#5182) — the WAI-ARIA tabs pattern with manual
  //   activation: arrows (TabBar) only move focus. No dnd-kit KeyboardSensor is
  //   registered, so these keys are not a drag gesture; they stop here so they
  //   never reach the terminal or a global shortcut handler.
  // - Delete/Backspace close it (A11Y2-011): the close glyph is a pointer-only
  //   affordance (a nested button inside `role="tab"` is invalid), so this goes
  //   through the same guarded path as the X.
  // - Shift+F10 / the ContextMenu key open its context menu (#5182), which
  //   WKWebView does not do natively.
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
      className={`tab ${tab.isActive ? "tab--active" : ""}`}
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
      title={tabTooltip}
      data-testid={`tab-${tab.id}`}
      data-title-floor={titleFloor > 0 ? titleFloor : undefined}
      data-title-reserve={titleReserve > 0 ? titleReserve : undefined}
      {...attributes}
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
      aria-keyshortcuts="Enter Space Delete"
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
      {shownStatus &&
        (() => {
          const StatusIcon = STATUS_ICON[shownStatus];
          return (
            <span
              className={`tab__state-dot tab__state-dot--${shownStatus}`}
              role="img"
              aria-label={statusLabel}
              title={statusLabel}
              data-testid={`tab-state-dot-${tab.id}`}
            >
              <StatusIcon
                size={ICON_SIZE.xs}
                aria-hidden
                className={shownStatus === "connecting" ? "motion-essential-spinner" : undefined}
              />
            </span>
          );
        })()}
      {shownStatus === "connecting" && reducedMotion && (
        <span className="tab__state-label" aria-hidden data-testid={`tab-state-label-${tab.id}`}>
          {serviceState?.word ?? connectionStateHeading("connecting")}
        </span>
      )}
      <TabTitle
        title={shownTitle}
        tabId={tab.id}
        isDirty={isDirty}
        otherTitles={otherTitles}
        onFloorChange={onTitleFloor}
      />
      {isBroadcast && (
        <span
          className="tab__broadcast-badge"
          role="img"
          aria-label="Broadcast target: input is sent to all group members"
          title="Broadcast target"
          data-testid={`tab-broadcast-badge-${tab.id}`}
        >
          <Radio size={ICON_SIZE.xs} aria-hidden />
        </span>
      )}
      {isRecording && <TabRecordingBadge tabId={tab.id} onStop={onStopRecording} />}
      {runningAutomation && (
        <TabAutomationBadge tabId={tab.id} info={runningAutomation} onStop={onStopAutomation} />
      )}
      {controlledByWindow && (
        <Tooltip
          content={`Taken over by ${controlledByWindow.name} — input and resize are disabled here. Click to focus that window.`}
          side="bottom"
        >
          {/* Not a nested button (A11Y2-011): a labelled image inside the tab,
              clickable with the pointer; keyboard users reach "Focus <window>"
              through the tab's context menu. */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut on a labelled image inside role="tab" (no nested control, A11Y2-011); keyboard users use the tab's context menu (Focus the window) */}
          <span
            className="tab__controlled-badge"
            role="img"
            onClick={(e) => {
              e.stopPropagation();
              onFocusOwningWindow?.(controlledByWindow.label);
            }}
            aria-label={`Taken over by ${controlledByWindow.name}; input and resize disabled here.`}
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
        <span
          className="tab__persistent-badge"
          role="img"
          aria-label="Background session"
          title="Background session — lives on the agent and survives closing termiHub and restarting this machine."
          data-testid={`tab-persistent-badge-${tab.id}`}
        >
          <span aria-hidden>∞</span>
        </span>
      )}
      {tab.spawned && (
        <span
          className="tab__spawned-badge"
          title="Spawned container"
          data-testid={`tab-spawned-badge-${tab.id}`}
        >
          Spawned
        </span>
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
      {/* Pointer-only close glyph (A11Y2-011). A focusable button nested in
          `role="tab"` is invalid and folded its label into the tab's name, so
          it is hidden from assistive tech; keyboard users close the focused
          tab with Delete/Backspace or the "Close tab" context-menu item
          (Shift+F10 / ContextMenu key). */}
      <Tooltip content="Close" side="bottom">
        <span
          className="tab__close"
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
    </div>
  );

  if (!isTerminalTab) {
    return (
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>{tabElement}</ContextMenuTrigger>
        <ContextMenuContent>
          <MenuItem onSelect={() => onSetColor?.()} data-testid="tab-context-set-color">
            <Palette size={ICON_SIZE.sm} /> Set color…
          </MenuItem>
          <MenuSeparator />
          {moveItems}
          <MenuSeparator />
          <MenuItem onSelect={() => onClose()} data-testid="tab-context-close">
            <X size={ICON_SIZE.sm} /> Close tab
          </MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>
    );
  }

  return (
    <ContextMenuRoot onOpenChange={(open) => onContextMenuOpenChange?.(open)}>
      <ContextMenuTrigger asChild>{tabElement}</ContextMenuTrigger>
      <ContextMenuContent>
        <MenuItem onSelect={() => onRename?.()} data-testid="tab-context-rename">
          <Pencil size={ICON_SIZE.sm} /> Rename
        </MenuItem>
        {isRecording && onStopRecording && (
          <MenuItem onSelect={() => onStopRecording()} data-testid="tab-context-stop-recording">
            <CircleStop size={ICON_SIZE.sm} /> Stop recording
          </MenuItem>
        )}
        {runningAutomation && onStopAutomation && (
          <MenuItem onSelect={() => onStopAutomation()} data-testid="tab-context-stop-automation">
            <CircleStop size={ICON_SIZE.sm} /> Stop automation
          </MenuItem>
        )}
        {onDisconnect && (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => onDisconnect()} data-testid="tab-context-disconnect">
              <Unplug size={ICON_SIZE.sm} /> Disconnect
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        {moveItems}
        <MenuItem onSelect={() => onMoveToNewWindow?.()} data-testid="tab-context-move-new-window">
          <ExternalLink size={ICON_SIZE.sm} /> Move to new window
        </MenuItem>
        {showMoveToExisting && (
          <MenuSub>
            <MenuSubTrigger data-testid="tab-context-move-window">
              <AppWindow size={ICON_SIZE.sm} /> Move to window
            </MenuSubTrigger>
            <MenuSubContent data-testid="tab-context-move-window-submenu">
              <MenuItem
                onSelect={() => onMoveToNewWindow?.()}
                data-testid="tab-context-move-window-new"
              >
                <Plus size={ICON_SIZE.sm} /> New window
              </MenuItem>
              <MenuSeparator />
              {pickerEntries.map((entry) => (
                <MenuItem
                  key={entry.label}
                  disabled={entry.isCurrent}
                  onSelect={() => {
                    if (!entry.isCurrent) onMoveToWindow?.(entry.label);
                  }}
                  data-testid={`tab-context-move-window-${entry.label}`}
                >
                  <AppWindow size={ICON_SIZE.sm} /> {entry.name}
                  {entry.isCurrent ? (
                    <span className="ui-menu__hint">current</span>
                  ) : (
                    tabCountHint(entry.tabCount) && (
                      <span className="ui-menu__hint">{tabCountHint(entry.tabCount)}</span>
                    )
                  )}
                </MenuItem>
              ))}
            </MenuSubContent>
          </MenuSub>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => onSave?.()} data-testid="tab-context-save">
          <FileDown size={ICON_SIZE.sm} /> Save to file
        </MenuItem>
        <MenuItem onSelect={() => onOpenInEditor?.()} data-testid="tab-context-open-in-editor">
          <FileSearch size={ICON_SIZE.sm} /> Open in editor
        </MenuItem>
        <MenuItem onSelect={() => onCopyToClipboard?.()} data-testid="tab-context-copy">
          <ClipboardCopy size={ICON_SIZE.sm} /> Copy all
        </MenuItem>
        <MenuItem onSelect={() => onClear?.()} data-testid="tab-context-clear">
          <Eraser size={ICON_SIZE.sm} /> Clear terminal
        </MenuItem>
        <MenuSeparator />
        <MenuCheckboxItem
          checked={horizontalScrolling}
          onSelect={() => onToggleHorizontalScrolling?.()}
          data-testid="tab-context-horizontal-scroll"
        >
          <MenuItemIndicator>
            <Check size={ICON_SIZE.sm} />
          </MenuItemIndicator>
          <ArrowRightLeft size={ICON_SIZE.sm} /> Horizontal scrolling
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuItem onSelect={() => onSetColor?.()} data-testid="tab-context-set-color">
          <Palette size={ICON_SIZE.sm} /> Set color…
        </MenuItem>
        {focusOwningWindowItem}
        <MenuSeparator />
        <MenuItem onSelect={() => onClose()} data-testid="tab-context-close">
          <X size={ICON_SIZE.sm} /> Close tab
        </MenuItem>
        {onCloseOthers && (
          <MenuItem onSelect={() => onCloseOthers()} data-testid="tab-context-close-others">
            <X size={ICON_SIZE.sm} /> Close others
          </MenuItem>
        )}
        {onCloseToRight && (
          <MenuItem onSelect={() => onCloseToRight()} data-testid="tab-context-close-right">
            <X size={ICON_SIZE.sm} /> Close tabs to the right
          </MenuItem>
        )}
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}
