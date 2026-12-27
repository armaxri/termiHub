import { useCallback } from "react";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useListMoves } from "@/hooks/useListReorder";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { EmptyState } from "@/components/ui";
import { ReorderList } from "@/components/ui/ReorderList";
import { hiddenWolDevices } from "@/store/hiddenWhileDeleting";
import type { WolDevice } from "@/types/network";
import { itemId, useWithoutHidden } from "@/utils/hiddenItems";
import { WOL_DEVICE_REORDER_TYPE, WolDeviceRow } from "./WolDeviceRow";

/** A device's name: its type-ahead label and its drag announcement. */
const deviceName = (device: WolDevice) => device.name;

/** Props of {@link WolDeviceList}. */
export interface WolDeviceListProps {
  /** Every saved device, in the user's order. */
  devices: WolDevice[];
  /** Send the magic packet to a device. */
  onWake: (device: WolDevice) => void;
  /** Why Wake is unavailable (#8337), or `null`. */
  wakeBlocked: string | null;
  /** Open the save dialog with the device in it. */
  onEdit: (device: WolDevice) => void;
  /** Save the device under a new name. */
  onRename: (device: WolDevice, name: string) => Promise<void>;
  /** Save a copy of the device. */
  onDuplicate: (device: WolDevice) => void;
  /** Remove the device for good, once the Undo window has ended. */
  commitDelete: (device: WolDevice) => Promise<void>;
  /** Move a device in the stored order (`reorderAndPersist`). */
  reorder: (oldIndex: number, newIndex: number) => unknown;
}

/**
 * The Wake-on-LAN panel's saved devices (#9686), on the shared list pieces
 * the HTTP monitors use: `TreeListRow` rows with one `RowMenu`, the roving
 * keys of `useFlatRovingNav` (arrows, Home/End, Enter edits, F2 renames,
 * Space wakes, Delete deletes), in-place rename, the user's order through
 * `useListMoves` and `ReorderList`, and the one delete flow (confirm, then
 * Undo) of `useUndoableDelete`.
 */
export function WolDeviceList({
  devices,
  onWake,
  wakeBlocked,
  onEdit,
  onRename,
  onDuplicate,
  commitDelete,
  reorder,
}: WolDeviceListProps) {
  // A deleted device is gone at once and back on Undo; it is removed once the window ends.
  const shown = useWithoutHidden(hiddenWolDevices, devices, itemId);
  const names = useSiblingNames(shown.map(deviceName));

  const removal = useUndoableDelete<WolDevice>({
    entity: "wolDevice",
    describe: (device) => ({ name: device.name }),
    removal: {
      hidden: hiddenWolDevices,
      id: (device) => device.id,
      commit: commitDelete,
      toastTestId: "wol-delete-undo-toast",
    },
  });

  const rename = useInlineRename({
    rename: async (id, name) => {
      const device = devices.find((d) => d.id === id);
      if (device && device.name !== name) await onRename(device, name);
    },
    focusRow: (id) => nav.focusRow(shown.findIndex((d) => d.id === id)),
  });

  const moves = useListMoves({ visible: shown, all: devices, reorder, nameOf: deviceName });

  const wake = useCallback(
    (device: WolDevice) => {
      if (wakeBlocked === null) onWake(device);
    },
    [onWake, wakeBlocked]
  );

  // Enter opens the device in the save dialog; Space wakes it, its run action.
  const nav = useFlatRovingNav<WolDevice, HTMLElement>(shown, deviceName, onEdit, {
    onRename: (device) => rename.start(device.id),
    onDelete: (device) => removal.request(device),
    onMove: (device, delta) => moves.moveBy(device.id, delta),
    onRun: (device) => wake(device),
    canRun: () => wakeBlocked === null,
  });

  return (
    <>
      {shown.length === 0 && (
        <EmptyState variant="panel" title="No saved devices" data-testid="wol-devices-empty" />
      )}
      {shown.length > 0 && (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          role="tree"
          aria-label="Saved devices"
          className="wol-devices"
          data-testid="wol-devices-list"
          onKeyDown={nav.onKeyDown}
        >
          <ReorderList
            type={WOL_DEVICE_REORDER_TYPE}
            items={devices}
            onReorder={moves.onReorder}
            nameOf={(id) => devices.find((d) => d.id === id)?.name ?? id}
          >
            {shown.map((device, index) => (
              <WolDeviceRow
                key={device.id}
                device={device}
                onWake={wake}
                wakeBlocked={wakeBlocked}
                onEdit={onEdit}
                onRename={rename.start}
                onDuplicate={onDuplicate}
                onDelete={removal.request}
                onMove={(delta) => moves.moveBy(device.id, delta)}
                canMove={(delta) => moves.canMoveBy(device.id, delta)}
                rowProps={nav.getRowProps(index)}
                rename={rename.fieldFor(device.id, device.name)}
                siblingNames={names}
              />
            ))}
          </ReorderList>
        </div>
      )}
      {removal.dialog}
    </>
  );
}
