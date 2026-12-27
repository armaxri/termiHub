import type { MouseEvent } from "react";
import { Computer, Power } from "lucide-react";
import {
  Button,
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  MoveMenuItems,
  RenameMenuItem,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { useReorderRow } from "@/hooks/useListReorder";
import { tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import type { WolDevice } from "@/types/network";
import { rowTooltip } from "@/utils/rowTooltip";

/** The drag type of a saved Wake-on-LAN device row (#9686). */
export const WOL_DEVICE_REORDER_TYPE = "wol-device";

/** The tooltip lines of a saved device: its MAC, where the packet goes, the host to ping. */
export function wolDeviceDetails(device: WolDevice): string[] {
  const host = device.host?.trim();
  return rowTooltip({
    facts: [
      device.mac,
      `Broadcast ${device.broadcast}, port ${device.port}`,
      host ? `Host ${host}` : null,
    ],
  });
}

/** Props of {@link WolDeviceRow}. */
export interface WolDeviceRowProps {
  device: WolDevice;
  /** Send the magic packet: the row's run action (hover, Space, the menu's first item). */
  onWake: (device: WolDevice) => void;
  /** Why Wake is unavailable here (#8337), or `null` while it can send. */
  wakeBlocked: string | null;
  /** Open the save dialog with the device in it (Enter, double-click, Edit…). */
  onEdit: (device: WolDevice) => void;
  /** Rename it in place (F2, the menu's Rename). */
  onRename: (id: string) => void;
  /** Save a copy of it. */
  onDuplicate: (device: WolDevice) => void;
  /** Start the shared delete flow (Delete, the menu's last item). */
  onDelete: (device: WolDevice) => void;
  /** Move it one place up (`-1`) or down (`1`) in the user's order. */
  onMove: (delta: -1 | 1) => void;
  /** Whether it can move that way. */
  canMove: (delta: -1 | 1) => boolean;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: TreeListRowRoving;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  /** The list's device names, for the name's sibling-aware cut. */
  siblingNames?: readonly string[];
}

/**
 * One saved Wake-on-LAN device (#9686), on the shared list row the HTTP
 * monitors use: its icon and name, with its MAC, broadcast and host in its
 * tooltip. Wake is its hover action and Space; its menu (right-click, "…",
 * Shift+F10) has Wake, Edit…, Rename, Duplicate, Move up / down and Delete…,
 * in the shared order. Enter and double-click open it in the save dialog.
 */
export function WolDeviceRow({
  device,
  onWake,
  wakeBlocked,
  onEdit,
  onRename,
  onDuplicate,
  onDelete,
  onMove,
  canMove,
  rowProps,
  rename,
  siblingNames,
}: WolDeviceRowProps) {
  const id = device.id;
  const reorder = useReorderRow({
    id,
    type: WOL_DEVICE_REORDER_TYPE,
    disabled: rename !== undefined,
  });
  const wakeLabel = `Wake ${device.name}`;

  const wake = (e: MouseEvent) => {
    // Waking never also opens the device.
    e.stopPropagation();
    onWake(device);
  };

  const action = (
    <Tooltip content={wakeBlocked ?? "Wake"} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={wakeLabel}
        // Pointer-only, as on every list row: the menu and Space do the same.
        aria-hidden="true"
        tabIndex={-1}
        errorToast={false}
        // Off, but still pointable, so its tooltip says why (#8337).
        aria-disabled={wakeBlocked !== null || undefined}
        data-testid={`wol-device-wake-${id}`}
        icon={<Power size={ROW_ACTION_ICON_SIZE} />}
        onClick={wake}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  // One item list for the right-click menu, "…" and Shift+F10 (#7908).
  const menu = (
    <>
      <MenuItem
        icon={<Power size={ICON_SIZE.sm} />}
        shortcut={localKeyShortcut("listRow", "run")}
        disabledReason={wakeBlocked}
        onSelect={() => onWake(device)}
        data-testid={`wol-device-menu-wake-${id}`}
      >
        Wake
      </MenuItem>
      <MenuSeparator />
      <EditMenuItem
        enterOpens
        onSelect={() => onEdit(device)}
        testId={`wol-device-menu-edit-${id}`}
      />
      <RenameMenuItem onSelect={() => onRename(id)} testId={`wol-device-menu-rename-${id}`} />
      <DuplicateMenuItem
        onSelect={() => onDuplicate(device)}
        testId={`wol-device-menu-duplicate-${id}`}
      />
      <MoveMenuItems
        onMove={onMove}
        canMoveUp={canMove(-1)}
        canMoveDown={canMove(1)}
        testIdOf={(d) => `wol-device-menu-move-${d}-${id}`}
      />
      <DeleteMenuItem onSelect={() => onDelete(device)} testId={`wol-device-menu-delete-${id}`} />
    </>
  );

  return (
    <TreeListRow
      menu={menu}
      name={device.name}
      siblingNames={siblingNames}
      icon={<Computer size={ICON_SIZE.md} aria-hidden="true" />}
      action={action}
      details={wolDeviceDetails(device)}
      rowProps={rowProps}
      indentPx={treeRowPaddingLeft(0)}
      reorder={reorder}
      rename={rename}
      onDoubleClick={() => onEdit(device)}
      contextLabel={tf("rowMenu.more", { name: device.name })}
      wrapperTestId={`wol-device-${id}`}
      testId={`wol-device-row-${id}`}
      nameTestId={`wol-device-name-${id}`}
      moreTestId={`wol-device-more-${id}`}
      renameTestId={`wol-device-rename-${id}`}
    />
  );
}
