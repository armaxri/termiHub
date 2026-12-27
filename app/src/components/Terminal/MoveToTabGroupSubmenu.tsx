import { Layers, Plus } from "lucide-react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TabGroupChoice } from "@/utils/tabGroupMove";

/** Props for {@link MoveToTabGroupSubmenu}. */
export interface MoveToTabGroupSubmenuProps {
  /**
   * The menu's test-id prefix: the trigger is `<prefix>`, the submenu
   * `<prefix>-submenu`, "New tab group" `<prefix>-new` and each group
   * `<prefix>-<groupId>`.
   */
  testIdPrefix: string;
  /** The tab groups it can move to (every group but the shown one), in strip order. */
  groups: readonly TabGroupChoice[];
  /** Move into the existing group `groupId`. */
  onMoveToGroup: (groupId: string) => void;
  /** Move into a new tab group, as a drop on the "New tab group" control does. */
  onMoveToNewGroup: () => void;
}

/**
 * "Move to tab group ▸" (#9418), built like the "Move to window ▸" submenu
 * (`MoveToWindowSubmenu`): the other groups by name with their colour dot,
 * then "New tab group". With no other group it is the one item "Move to new
 * tab group", as "Move tab to new window" stands alone with one window.
 */
export function MoveToTabGroupSubmenu({
  testIdPrefix,
  groups,
  onMoveToGroup,
  onMoveToNewGroup,
}: MoveToTabGroupSubmenuProps) {
  if (groups.length === 0) {
    return (
      <MenuItem onSelect={() => onMoveToNewGroup()} data-testid={`${testIdPrefix}-new`}>
        <Layers size={ICON_SIZE.sm} /> Move to new tab group
      </MenuItem>
    );
  }
  return (
    <MenuSub>
      <MenuSubTrigger data-testid={testIdPrefix}>
        <Layers size={ICON_SIZE.sm} /> Move to tab group
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-submenu`}>
        {groups.map((group) => (
          <MenuItem
            key={group.id}
            onSelect={() => onMoveToGroup(group.id)}
            data-testid={`${testIdPrefix}-${group.id}`}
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
        <MenuSeparator />
        <MenuItem onSelect={() => onMoveToNewGroup()} data-testid={`${testIdPrefix}-new`}>
          <Plus size={ICON_SIZE.sm} /> New tab group
        </MenuItem>
      </MenuSubContent>
    </MenuSub>
  );
}
