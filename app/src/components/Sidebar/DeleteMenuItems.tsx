import { Trash2 } from "lucide-react";
import { MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { moveToTrashLabel } from "@/utils/fileTrash";
import { fileListShortcut } from "./fileListShortcut";

/** Props for {@link DeleteMenuItems}. */
export interface DeleteMenuItemsProps {
  /** The files are on this computer: Delete moves them to the Trash. */
  local: boolean;
  /** How many items the menu acts on; above one the labels say so. */
  count: number;
  disabled?: boolean;
  /** Why the items are off (#9023): they stay reachable and say why. */
  disabledReason?: string | null;
  onDelete: () => void;
  /** Skip the Trash; only offered for local files. */
  onDeletePermanently: () => void;
  /** Test ids are `<prefix>-delete` and `<prefix>-delete-permanently`. */
  testIdPrefix: string;
}

/**
 * The delete items of a file row's or a selection's menu (#8802), one look in
 * the sidebar File browser and the transfer-view panes. For local files the
 * first is "Move to Trash" ("Move to Recycle Bin" on Windows), followed by
 * "Delete permanently…"; a remote host has no Trash, so there it is a single
 * "Delete…" that asks first.
 */
export function DeleteMenuItems({
  local,
  count,
  disabled,
  disabledReason,
  onDelete,
  onDeletePermanently,
  testIdPrefix,
}: DeleteMenuItemsProps) {
  const suffix = count > 1 ? ` (${count} items)` : "";
  return (
    <>
      <MenuItem
        danger
        disabled={disabled}
        disabledReason={disabledReason}
        onSelect={onDelete}
        shortcut={fileListShortcut("delete")}
        data-testid={`${testIdPrefix}-delete`}
      >
        <Trash2 size={ICON_SIZE.sm} /> {local ? moveToTrashLabel() : "Delete…"}
        {suffix}
      </MenuItem>
      {local && (
        <MenuItem
          danger
          disabled={disabled}
          disabledReason={disabledReason}
          onSelect={onDeletePermanently}
          shortcut={fileListShortcut("deletePermanently")}
          data-testid={`${testIdPrefix}-delete-permanently`}
        >
          <Trash2 size={ICON_SIZE.sm} /> Delete permanently…{suffix}
        </MenuItem>
      )}
    </>
  );
}
