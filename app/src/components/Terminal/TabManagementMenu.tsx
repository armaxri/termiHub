import {
  X,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  LayoutGrid,
  Palette,
  Pin,
  PinOff,
  SquareSplitHorizontal,
} from "lucide-react";
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, RenameMenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import { hasOtherWindows } from "@/utils/windowPicker";
import { MoveToWindowSubmenu } from "./MoveToWindowSubmenu";
import { MoveToTabGroupSubmenu } from "./MoveToTabGroupSubmenu";
import type { TabGroupChoice, TabGroupMoveTarget } from "@/utils/tabGroupMove";
import { keepsPinnedHint } from "@/utils/pinnedTabs";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import { localKeyShortcut } from "@/services/localKeys";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { commandIcon } from "@/services/commandIcons";
import { reopenClosedTab, useNewestClosedTab } from "@/utils/closedTabStack";
import { t } from "@/i18n/catalog";

/**
 * The tab-management actions every tab kind's context menu offers (#7061):
 * rename, move within the strip or to a panel or window, set the colour and
 * close one or several tabs. Each item is shown only when its action is given,
 * so a kind that cannot be renamed or moved simply leaves the action out — and
 * the matching gesture (double-click rename, tear-off) is bound from the same
 * action, so the menu and the gesture never disagree.
 *
 * Kind-specific items (a terminal's Disconnect, Save to file, Copy all, …) are
 * placed by the caller between {@link TabManagementTop} and the move, colour
 * and close sections. New tab-wide actions (like pinning, #7060) are added
 * here so every kind gets them at once.
 *
 * Items that have a key show it in the menu's shortcut slot (#7173), the way
 * the terminal menu does: a rebindable action shows its live binding (and
 * nothing once it is unbound), and a key of the focused tab (Move left/right)
 * comes from the widget-keys table in `services/localKeys.ts`.
 */
export interface TabManagementActions {
  /** Rename the tab; omitted where the kind cannot be renamed. */
  onRename?: () => void;
  /** Pin or unpin the tab (#7060); the item reads "Unpin tab" while {@link pinned}. */
  onPin?: () => void;
  /** The tab is pinned (#7060). */
  pinned?: boolean;
  /** Move one place left (#4329); omitted on the first tab, which turns the item off. */
  onMoveLeft?: () => void;
  /** Move one place right (#4329); omitted on the last tab. */
  onMoveRight?: () => void;
  /**
   * Why a move that is left out is off (#9752). Omitted, the item says the tab
   * is already the first or last one; the strip passes the pinned boundary's
   * reason where a move stops there.
   */
  moveOffReasons?: MoveOffReasons;
  /** Split out into a new panel (#4329); omitted when the tab is alone. */
  onMoveToNewPanel?: () => void;
  /** The group's other panels for "Move to panel ▸" (#6750). */
  moveTargets?: readonly PanelMoveTarget[];
  /** Move into the existing panel `panelId` (#6750). */
  onMoveToPanel?: (panelId: string) => void;
  /** The window's other tab groups for "Move to tab group ▸" (#9418). */
  tabGroupTargets?: readonly TabGroupChoice[];
  /** Move to another or a new tab group (#9418); omitted where the tab cannot move. */
  onMoveToTabGroup?: (target: TabGroupMoveTarget) => void;
  /** Tear out into a new window (#1901); omitted where the hand-off cannot carry the kind. */
  onMoveToNewWindow?: () => void;
  /** Move into the existing window `label` (#1901). */
  onMoveToWindow?: (label: string) => void;
  /**
   * Move every tab of this tab's panel to a new or existing window (#8685);
   * omitted when the tab is alone in its panel, where "Move to window" says it.
   */
  onMovePanelToWindow?: (target: MoveWindowTarget) => void;
  /** Open windows for the "Move to window ▸" picker (#1901). */
  windows?: WindowInfo[];
  /** The window this tab renders in. */
  currentWindowLabel?: string | null;
  /** Pick the tab's colour. */
  onSetColor?: () => void;
  /** Close the tab. */
  onClose: () => void;
  /** Close the panel's other tabs (#6161); omitted when there are none. */
  onCloseOthers?: () => void;
  /** Close the tabs right of this one (#6161); omitted when there are none. */
  onCloseToRight?: () => void;
  /** Close every unpinned tab of the panel (#7060); omitted when there are none. */
  onCloseAll?: () => void;
  /**
   * Pinned tabs each bulk close leaves open (#7060), shown on its item
   * ("Close others · keeps 2 pinned"). Zero or omitted shows no hint.
   */
  keepsPinned?: { others?: number; right?: number; all?: number };
}

/** The tab's identity items: Rename and Pin/Unpin (#7060). Shown first in every tab menu. */
export function TabManagementTop({
  onRename,
  onPin,
  pinned = false,
}: Pick<TabManagementActions, "onRename" | "onPin" | "pinned">) {
  return (
    <>
      {/* The one Rename item (#7929): F2, and the field opens after the menu closes. */}
      {onRename && <RenameMenuItem onSelect={() => onRename()} testId="tab-context-rename" />}
      {onPin && (
        <MenuItem
          onSelect={() => onPin()}
          shortcut={getActionAccelerator("toggle-pin-tab")}
          data-testid="tab-context-pin"
        >
          {pinned ? (
            <>
              <PinOff size={ICON_SIZE.sm} /> {actionLabel("toggle-pin-tab", { pinned })}
            </>
          ) : (
            <>
              <Pin size={ICON_SIZE.sm} /> {actionLabel("toggle-pin-tab", { pinned })}
            </>
          )}
        </MenuItem>
      )}
    </>
  );
}

/** Why Move left / Move right is off, each overriding the item's own edge reason. */
export interface MoveOffReasons {
  left?: string;
  right?: string;
}

/** The edge reasons of each widget's moves: already first, already last (#9752). */
const EDGE_REASONS = {
  tab: { left: "tabMove.firstTab", right: "tabMove.lastTab" },
  tabGroupChip: { left: "tabMove.firstGroup", right: "tabMove.lastGroup" },
} as const;

/**
 * "Move left" and "Move right", with the focused item's reorder keys in the
 * shortcut slot. The tab menu and the tab-group chip menu (#8362) both use it,
 * so the two read and look the same; each passes the widget whose keys move it
 * and the test-id prefix of its menu. A move that cannot happen stays
 * reachable and says why (#9752): already the first or last, or the reason
 * the caller passes (the pinned boundary).
 */
export function MoveLeftRightItems({
  onMoveLeft,
  onMoveRight,
  moveOffReasons = {},
  keys = "tab",
  testIdPrefix = "tab-context",
}: Pick<TabManagementActions, "onMoveLeft" | "onMoveRight" | "moveOffReasons"> & {
  /** The widget whose `reorder` keys move the item (`services/localKeys.ts`). */
  keys?: "tab" | "tabGroupChip";
  /** The menu's test-id prefix: `<prefix>-move-left` / `<prefix>-move-right`. */
  testIdPrefix?: string;
}) {
  return (
    <>
      <MenuItem
        disabledReason={onMoveLeft ? null : (moveOffReasons.left ?? t(EDGE_REASONS[keys].left))}
        onSelect={() => onMoveLeft?.()}
        shortcut={localKeyShortcut(keys, "reorder", 0)}
        data-testid={`${testIdPrefix}-move-left`}
      >
        <ArrowLeft size={ICON_SIZE.sm} /> Move left
      </MenuItem>
      <MenuItem
        disabledReason={onMoveRight ? null : (moveOffReasons.right ?? t(EDGE_REASONS[keys].right))}
        onSelect={() => onMoveRight?.()}
        shortcut={localKeyShortcut(keys, "reorder", 1)}
        data-testid={`${testIdPrefix}-move-right`}
      >
        <ArrowRight size={ICON_SIZE.sm} /> Move right
      </MenuItem>
    </>
  );
}

/**
 * Moving the tab without dragging it (#4329, #6750, #1901, #9418): left/right,
 * to a new or existing panel, to a new or existing tab group, to a new or
 * existing window — and the whole panel to a window (#8685).
 */
export function TabManagementMove({
  onMoveLeft,
  onMoveRight,
  moveOffReasons,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
  tabGroupTargets = [],
  onMoveToTabGroup,
  onMoveToNewWindow,
  onMoveToWindow,
  onMovePanelToWindow,
  windows = [],
  currentWindowLabel = null,
}: Omit<
  TabManagementActions,
  | "onRename"
  | "onPin"
  | "pinned"
  | "onSetColor"
  | "onClose"
  | "onCloseOthers"
  | "onCloseToRight"
  | "onCloseAll"
  | "keepsPinned"
>) {
  const showMoveToExisting = !!onMoveToNewWindow && hasOtherWindows(windows, currentWindowLabel);
  return (
    <>
      <MoveLeftRightItems
        onMoveLeft={onMoveLeft}
        onMoveRight={onMoveRight}
        moveOffReasons={moveOffReasons}
      />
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
                shortcut={
                  target.direction
                    ? getActionAccelerator(`move-tab-to-panel-${target.direction}`)
                    : null
                }
                data-testid={`tab-context-move-panel-${target.panelId}`}
              >
                <LayoutGrid size={ICON_SIZE.sm} /> {target.place}
                {target.activeTitle && <span className="ui-menu__hint">{target.activeTitle}</span>}
              </MenuItem>
            ))}
          </MenuSubContent>
        </MenuSub>
      )}
      {onMoveToTabGroup && (
        <MoveToTabGroupSubmenu
          testIdPrefix="tab-context-move-group"
          groups={tabGroupTargets}
          onMoveToGroup={(groupId) => onMoveToTabGroup({ kind: "existing", groupId })}
          onMoveToNewGroup={() => onMoveToTabGroup({ kind: "new" })}
        />
      )}
      {onMoveToNewWindow && (
        <MenuItem
          onSelect={() => onMoveToNewWindow()}
          shortcut={getActionAccelerator("move-tab-to-new-window")}
          data-testid="tab-context-move-new-window"
        >
          <ExternalLink size={ICON_SIZE.sm} /> {actionLabel("move-tab-to-new-window")}
        </MenuItem>
      )}
      {showMoveToExisting && (
        <MoveToWindowSubmenu
          // The palette's "Move tab to window…" by the same name (#9476).
          label="Move tab to window"
          testIdPrefix="tab-context-move-window"
          windows={windows}
          currentWindowLabel={currentWindowLabel}
          onMoveToNewWindow={onMoveToNewWindow}
          onMoveToWindow={(label) => onMoveToWindow?.(label)}
          newWindowShortcut={getActionAccelerator("move-tab-to-new-window")}
        />
      )}
      {onMovePanelToWindow && (
        <MoveToWindowSubmenu
          // Every tab of this panel, named like "Move group to window": not the
          // palette's "Move all tabs to window…", which empties the window (#9476).
          label="Move panel to window"
          testIdPrefix="tab-context-move-all-window"
          windows={windows}
          currentWindowLabel={currentWindowLabel}
          onMoveToNewWindow={() => onMovePanelToWindow({ kind: "new" })}
          onMoveToWindow={(label) => onMovePanelToWindow({ kind: "existing", label })}
        />
      )}
    </>
  );
}

/**
 * "Maximize panel", or "Restore panel" while this tab is the maximized one
 * (#8864): the tab over the whole window, the way Cmd/Ctrl+Shift+Enter does,
 * named and keyed like the palette's command. The tab menu and the in-terminal
 * menu both show it, so a mouse user finds the feature.
 */
export function TabManagementMaximize({
  onToggleMaximize,
  maximized = false,
}: {
  onToggleMaximize?: () => void;
  maximized?: boolean;
}) {
  if (!onToggleMaximize) return null;
  const Icon = maximized ? MEANING_ICONS.restorePanel : MEANING_ICONS.maximizePanel;
  return (
    <MenuItem
      onSelect={() => onToggleMaximize()}
      shortcut={getActionAccelerator("zoom-panel")}
      data-testid="tab-context-maximize"
    >
      <Icon size={ICON_SIZE.sm} /> {actionLabel("zoom-panel", { maximized })}
    </MenuItem>
  );
}

/** "Set color…", shown just above the close items in every tab menu. */
export function TabManagementColor({
  onSetColor,
  testId = "tab-context-set-color",
}: Pick<TabManagementActions, "onSetColor"> & {
  /** The item's test id; the tab-group chip menu passes its own (#8362). */
  testId?: string;
}) {
  if (!onSetColor) return null;
  return (
    <MenuItem onSelect={() => onSetColor()} data-testid={testId}>
      <Palette size={ICON_SIZE.sm} /> Set color…
    </MenuItem>
  );
}

/** A bulk-close item's "keeps N pinned" hint (#7060), or nothing. */
function KeepsPinned({ count }: { count?: number }) {
  const hint = keepsPinnedHint(count ?? 0);
  return hint ? <span className="ui-menu__hint">{hint}</span> : null;
}

/** The "Reopen closed tab" command's glyph, as the palette shows it. */
const ReopenIcon = commandIcon("reopen-closed-tab");

/**
 * Close this tab, the others, the ones to its right (#6161), or all of them
 * (#7060). Pinned tabs stay open on the bulk closes, and the items say so.
 * "Reopen closed tab" (#9149) leads the group while a closed tab is
 * remembered, with its shortcut, doing what the shortcut does. The group is
 * always last, and ends with its close rows (#9752): the menu's last row is a
 * close, and Reopen is never one slip below "Close all".
 */
export function TabManagementClose({
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  keepsPinned = {},
}: Pick<
  TabManagementActions,
  "onClose" | "onCloseOthers" | "onCloseToRight" | "onCloseAll" | "keepsPinned"
>) {
  const newestClosed = useNewestClosedTab();
  return (
    <>
      {newestClosed && (
        <MenuItem
          onSelect={() => reopenClosedTab()}
          shortcut={getActionAccelerator("reopen-closed-tab")}
          data-testid="tab-context-reopen-closed"
        >
          <ReopenIcon size={ICON_SIZE.sm} /> {actionLabel("reopen-closed-tab")}
        </MenuItem>
      )}
      <MenuItem
        onSelect={() => onClose()}
        shortcut={getActionAccelerator("close-tab")}
        data-testid="tab-context-close"
      >
        <X size={ICON_SIZE.sm} /> {actionLabel("close-tab")}
      </MenuItem>
      {onCloseOthers && (
        <MenuItem onSelect={() => onCloseOthers()} data-testid="tab-context-close-others">
          <X size={ICON_SIZE.sm} /> Close others
          <KeepsPinned count={keepsPinned.others} />
        </MenuItem>
      )}
      {onCloseToRight && (
        <MenuItem onSelect={() => onCloseToRight()} data-testid="tab-context-close-right">
          <X size={ICON_SIZE.sm} /> Close tabs to the right
          <KeepsPinned count={keepsPinned.right} />
        </MenuItem>
      )}
      {onCloseAll && (
        <MenuItem onSelect={() => onCloseAll()} data-testid="tab-context-close-all">
          <X size={ICON_SIZE.sm} /> Close all
          <KeepsPinned count={keepsPinned.all} />
        </MenuItem>
      )}
    </>
  );
}
