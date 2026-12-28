import { LayoutGrid, Layers, MoveRight, Plus, SquareSplitHorizontal } from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import type { TabGroupChoice, TabGroupMoveTarget } from "@/utils/tabGroupMove";
import { buildWindowPickerEntries, hasOtherWindows } from "@/utils/windowPicker";
import { getActionAccelerator } from "@/services/keybindings";
import { MoveToWindowSubmenu } from "./MoveToWindowSubmenu";
import { WindowPickerItems } from "./WindowPickerItems";

/** Props for {@link MoveToSubmenu}: the destinations of one tab, each omitted where it cannot go. */
export interface MoveToSubmenuProps {
  /** Split out into a new panel (#4329); omitted when the tab is alone. */
  onMoveToNewPanel?: () => void;
  /** The group's other panels (#6750). */
  moveTargets?: readonly PanelMoveTarget[];
  /** Move into the existing panel `panelId` (#6750). */
  onMoveToPanel?: (panelId: string) => void;
  /** The window's other tab groups (#9418). */
  tabGroupTargets?: readonly TabGroupChoice[];
  /** Move to another or a new tab group (#9418). */
  onMoveToTabGroup?: (target: TabGroupMoveTarget) => void;
  /** Tear out into a new window (#1901). */
  onMoveToNewWindow?: () => void;
  /** Move into the existing window `label` (#1901). */
  onMoveToWindow?: (label: string) => void;
  /** Move every tab of this tab's panel to a window (#8685). */
  onMovePanelToWindow?: (target: MoveWindowTarget) => void;
  /** Open windows; listed only while another one than the current is open. */
  windows?: readonly WindowInfo[];
  /** The window the menu opened in, listed disabled as "current". */
  currentWindowLabel?: string | null;
}

/** A panel's row name: "Right panel", "Top left panel", or "Pane 3" as it stands. */
export function panelRowName(place: string): string {
  return /^Pane \d+$/.test(place) ? place : `${place} panel`;
}

/**
 * "Move to ▸" (#9916): every place a tab can go without dragging it, one row
 * of the tab menu, so a split, a second window or a tab group no longer
 * lengthens the menu. Grouped by kind, each kind's "New …" first: panels
 * (with their `move-tab-to-panel-*` keys), tab groups, windows (with "Move
 * tab to new window"'s key), then "Whole panel to window ▸". Each row keeps
 * the test id it had as its own row or submenu. Renders nothing when the tab
 * has nowhere to go.
 */
export function MoveToSubmenu({
  onMoveToNewPanel,
  moveTargets = [],
  onMoveToPanel,
  tabGroupTargets = [],
  onMoveToTabGroup,
  onMoveToNewWindow,
  onMoveToWindow,
  onMovePanelToWindow,
  windows = [],
  currentWindowLabel = null,
}: MoveToSubmenuProps) {
  const panels = onMoveToPanel ? moveTargets : [];
  const hasPanels = !!onMoveToNewPanel || panels.length > 0;
  const windowEntries =
    onMoveToNewWindow && hasOtherWindows([...windows], currentWindowLabel)
      ? buildWindowPickerEntries(windows, currentWindowLabel)
      : [];
  if (!hasPanels && !onMoveToTabGroup && !onMoveToNewWindow && !onMovePanelToWindow) return null;
  return (
    <MenuSub>
      <MenuSubTrigger data-testid="tab-context-move-to">
        <MoveRight size={ICON_SIZE.sm} /> Move to
      </MenuSubTrigger>
      <MenuSubContent sideOffset={4} data-testid="tab-context-move-to-submenu">
        {onMoveToNewPanel && (
          <MenuItem onSelect={() => onMoveToNewPanel()} data-testid="tab-context-move-new-panel">
            <SquareSplitHorizontal size={ICON_SIZE.sm} /> New panel
          </MenuItem>
        )}
        {panels.map((target) => (
          <MenuItem
            key={target.panelId}
            onSelect={() => onMoveToPanel?.(target.panelId)}
            shortcut={
              target.direction
                ? getActionAccelerator(`move-tab-to-panel-${target.direction}`)
                : null
            }
            data-testid={`tab-context-move-panel-${target.panelId}`}
          >
            <LayoutGrid size={ICON_SIZE.sm} /> {panelRowName(target.place)}
            {target.activeTitle && <span className="ui-menu__hint">{target.activeTitle}</span>}
          </MenuItem>
        ))}
        {onMoveToTabGroup && (
          <>
            {hasPanels && <MenuSeparator />}
            <MenuItem
              onSelect={() => onMoveToTabGroup({ kind: "new" })}
              data-testid="tab-context-move-group-new"
            >
              <Plus size={ICON_SIZE.sm} /> New tab group
            </MenuItem>
            {tabGroupTargets.map((group) => (
              <MenuItem
                key={group.id}
                onSelect={() => onMoveToTabGroup({ kind: "existing", groupId: group.id })}
                data-testid={`tab-context-move-group-${group.id}`}
              >
                <Layers size={ICON_SIZE.sm} />
                {group.color && (
                  <span
                    className="tab-group-chip__dot"
                    style={{ backgroundColor: group.color }}
                    aria-hidden
                  />
                )}
                {group.name}
              </MenuItem>
            ))}
          </>
        )}
        {onMoveToNewWindow && (
          <>
            {(hasPanels || onMoveToTabGroup) && <MenuSeparator />}
            <WindowPickerItems
              entries={windowEntries}
              onNewWindow={onMoveToNewWindow}
              onPickWindow={(label) => onMoveToWindow?.(label)}
              testIdPrefix="tab-context-move-window"
              newWindowTestId="tab-context-move-new-window"
              newWindowShortcut={getActionAccelerator("move-tab-to-new-window")}
              compact
            />
          </>
        )}
        {onMovePanelToWindow && (
          <>
            {(hasPanels || onMoveToTabGroup || onMoveToNewWindow) && <MenuSeparator />}
            <MoveToWindowSubmenu
              // Every tab of this panel (#8685): not the palette's "Move all
              // tabs to window…", which empties the window (#9476).
              label="Whole panel to window"
              testIdPrefix="tab-context-move-all-window"
              windows={windows}
              currentWindowLabel={currentWindowLabel}
              onMoveToNewWindow={() => onMovePanelToWindow({ kind: "new" })}
              onMoveToWindow={(label) => onMovePanelToWindow({ kind: "existing", label })}
            />
          </>
        )}
      </MenuSubContent>
    </MenuSub>
  );
}
