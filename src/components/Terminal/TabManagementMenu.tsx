import {
  X,
  ArrowLeft,
  ArrowRight,
  AppWindow,
  ExternalLink,
  LayoutGrid,
  Palette,
  Pencil,
  Plus,
  SquareSplitHorizontal,
} from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import { buildWindowPickerEntries, hasOtherWindows, tabCountHint } from "@/utils/windowPicker";

/**
 * The tab-management actions every tab kind's context menu offers (#7061):
 * rename, move within the strip or to a panel or window, set the colour and
 * close one or several tabs. Each item is shown only when its action is given,
 * so a kind that cannot be renamed or moved simply leaves the action out — and
 * the matching gesture (double-click rename, tear-off) is bound from the same
 * action, so the menu and the gesture never disagree.
 *
 * Kind-specific items (a terminal's Disconnect, Save to file, Copy all, …) are
 * placed by the caller between {@link TabManagementTop} and
 * {@link TabManagementBottom}. New tab-wide actions (e.g. pinning, #7060) are
 * added here so every kind gets them at once.
 */
export interface TabManagementActions {
  /** Rename the tab; omitted where the kind cannot be renamed. */
  onRename?: () => void;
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
}

/** The tab's identity items: Rename. Shown first in every tab menu. */
export function TabManagementTop({ onRename }: Pick<TabManagementActions, "onRename">) {
  if (!onRename) return null;
  return (
    <MenuItem onSelect={() => onRename()} data-testid="tab-context-rename">
      <Pencil size={ICON_SIZE.sm} /> Rename
    </MenuItem>
  );
}

/**
 * Moving the tab without dragging it (#4329, #6750, #1901): left/right, to a
 * new or existing panel, to a new or existing window.
 */
export function TabManagementMove({
  onMoveLeft,
  onMoveRight,
  onMoveToNewPanel,
  moveTargets,
  onMoveToPanel,
  onMoveToNewWindow,
  onMoveToWindow,
  windows = [],
  currentWindowLabel = null,
}: Omit<
  TabManagementActions,
  "onRename" | "onSetColor" | "onClose" | "onCloseOthers" | "onCloseToRight"
>) {
  const pickerEntries = buildWindowPickerEntries(windows, currentWindowLabel);
  const showMoveToExisting = !!onMoveToNewWindow && hasOtherWindows(windows, currentWindowLabel);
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
      {onMoveToNewWindow && (
        <MenuItem onSelect={() => onMoveToNewWindow()} data-testid="tab-context-move-new-window">
          <ExternalLink size={ICON_SIZE.sm} /> Move to new window
        </MenuItem>
      )}
      {showMoveToExisting && (
        <MenuSub>
          <MenuSubTrigger data-testid="tab-context-move-window">
            <AppWindow size={ICON_SIZE.sm} /> Move to window
          </MenuSubTrigger>
          <MenuSubContent data-testid="tab-context-move-window-submenu">
            <MenuItem
              onSelect={() => onMoveToNewWindow()}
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
    </>
  );
}

/** "Set color…", shown just above the close items in every tab menu. */
export function TabManagementColor({ onSetColor }: Pick<TabManagementActions, "onSetColor">) {
  if (!onSetColor) return null;
  return (
    <MenuItem onSelect={() => onSetColor()} data-testid="tab-context-set-color">
      <Palette size={ICON_SIZE.sm} /> Set color…
    </MenuItem>
  );
}

/** Close this tab, the others, or the ones to its right (#6161). Always last. */
export function TabManagementClose({
  onClose,
  onCloseOthers,
  onCloseToRight,
}: Pick<TabManagementActions, "onClose" | "onCloseOthers" | "onCloseToRight">) {
  return (
    <>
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
    </>
  );
}
