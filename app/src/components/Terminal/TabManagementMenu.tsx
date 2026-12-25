import {
  X,
  ArrowLeft,
  ArrowRight,
  AppWindow,
  ExternalLink,
  LayoutGrid,
  Palette,
  Pin,
  PinOff,
  Plus,
  SquareSplitHorizontal,
} from "lucide-react";
import {
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  RenameMenuItem,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import { buildWindowPickerEntries, hasOtherWindows, tabCountHint } from "@/utils/windowPicker";
import { keepsPinnedHint } from "@/utils/pinnedTabs";
import { getActionAccelerator } from "@/services/keybindings";
import { localKeyShortcut } from "@/services/localKeys";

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
  /** Move one place left (#4329); omitted on the first tab, which disables the item. */
  onMoveLeft?: () => void;
  /** Move one place right (#4329); omitted on the last tab. */
  onMoveRight?: () => void;
  /** Split out into a new panel (#4329); omitted when the tab is alone. */
  onMoveToNewPanel?: () => void;
  /** The group's other panels for "Move to panel ▸" (#6750). */
  moveTargets?: readonly PanelMoveTarget[];
  /** Move into the existing panel `panelId` (#6750). */
  onMoveToPanel?: (panelId: string) => void;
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
              <PinOff size={ICON_SIZE.sm} /> Unpin tab
            </>
          ) : (
            <>
              <Pin size={ICON_SIZE.sm} /> Pin tab
            </>
          )}
        </MenuItem>
      )}
    </>
  );
}

/**
 * "Move left" and "Move right", with the focused item's reorder keys in the
 * shortcut slot. The tab menu and the tab-group chip menu (#8362) both use it,
 * so the two read and look the same; each passes the widget whose keys move it
 * and the test-id prefix of its menu.
 */
export function MoveLeftRightItems({
  onMoveLeft,
  onMoveRight,
  keys = "tab",
  testIdPrefix = "tab-context",
}: Pick<TabManagementActions, "onMoveLeft" | "onMoveRight"> & {
  /** The widget whose `reorder` keys move the item (`services/localKeys.ts`). */
  keys?: "tab" | "tabGroupChip";
  /** The menu's test-id prefix: `<prefix>-move-left` / `<prefix>-move-right`. */
  testIdPrefix?: string;
}) {
  return (
    <>
      <MenuItem
        disabled={!onMoveLeft}
        onSelect={() => onMoveLeft?.()}
        shortcut={localKeyShortcut(keys, "reorder", 0)}
        data-testid={`${testIdPrefix}-move-left`}
      >
        <ArrowLeft size={ICON_SIZE.sm} /> Move left
      </MenuItem>
      <MenuItem
        disabled={!onMoveRight}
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
 * Moving the tab without dragging it (#4329, #6750, #1901): left/right, to a
 * new or existing panel, to a new or existing window — and the whole panel to
 * a window (#8685).
 */
export function TabManagementMove({
  onMoveLeft,
  onMoveRight,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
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
      <MoveLeftRightItems onMoveLeft={onMoveLeft} onMoveRight={onMoveRight} />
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
      {onMoveToNewWindow && (
        <MenuItem
          onSelect={() => onMoveToNewWindow()}
          shortcut={getActionAccelerator("move-tab-to-new-window")}
          data-testid="tab-context-move-new-window"
        >
          <ExternalLink size={ICON_SIZE.sm} /> Move to new window
        </MenuItem>
      )}
      {showMoveToExisting && (
        <MoveToWindowSubmenu
          label="Move to window"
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
          label="Move all to window"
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

/** What a "Move … to window ▸" submenu needs (#1901, #8685). */
export interface MoveToWindowSubmenuProps {
  /** The trigger's words: "Move to window", "Move all to window", "Move group to window". */
  label: string;
  /**
   * The menu's test-id prefix: the trigger is `<prefix>`, the submenu
   * `<prefix>-submenu`, "New window" `<prefix>-new` and each window
   * `<prefix>-<label>`.
   */
  testIdPrefix: string;
  /** Open windows, listed by {@link buildWindowPickerEntries}. */
  windows: WindowInfo[];
  /** The window the menu opened in: listed, disabled, as "current". */
  currentWindowLabel: string | null;
  /** Move into a brand-new window. */
  onMoveToNewWindow: () => void;
  /** Move into the existing window `label`. */
  onMoveToWindow: (label: string) => void;
  /** The key shown on "New window", when the move has one. */
  newWindowShortcut?: string | null;
}

/**
 * The one "Move … to window ▸" submenu (#8685): "New window", then every open
 * window with its tab count, the current one disabled. The tab menu's move of
 * one tab, its move of the whole panel and the tab-group chip's move of the
 * whole group all render it, so they read and behave the same.
 */
export function MoveToWindowSubmenu({
  label,
  testIdPrefix,
  windows,
  currentWindowLabel,
  onMoveToNewWindow,
  onMoveToWindow,
  newWindowShortcut = null,
}: MoveToWindowSubmenuProps) {
  const entries = buildWindowPickerEntries(windows, currentWindowLabel);
  return (
    <MenuSub>
      <MenuSubTrigger data-testid={testIdPrefix}>
        <AppWindow size={ICON_SIZE.sm} /> {label}
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-submenu`}>
        <MenuItem
          onSelect={() => onMoveToNewWindow()}
          shortcut={newWindowShortcut}
          data-testid={`${testIdPrefix}-new`}
        >
          <Plus size={ICON_SIZE.sm} /> New window
        </MenuItem>
        {entries.length > 0 && <MenuSeparator />}
        {entries.map((entry) => (
          <MenuItem
            key={entry.label}
            disabled={entry.isCurrent}
            onSelect={() => {
              if (!entry.isCurrent) onMoveToWindow(entry.label);
            }}
            data-testid={`${testIdPrefix}-${entry.label}`}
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

/**
 * Close this tab, the others, the ones to its right (#6161), or all of them
 * (#7060). Pinned tabs stay open on the bulk closes, and the items say so.
 * Always last.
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
  return (
    <>
      <MenuItem
        onSelect={() => onClose()}
        shortcut={getActionAccelerator("close-tab")}
        data-testid="tab-context-close"
      >
        <X size={ICON_SIZE.sm} /> Close tab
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
