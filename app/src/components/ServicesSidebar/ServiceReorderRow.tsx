import type React from "react";
import { useReorderRow, type ReorderRow } from "@/hooks/useListReorder";
import type { EntryRow } from "@/utils/serviceRows";
import { SERVICE_REORDER_TYPE, serviceSlot } from "./useServiceTree";

/** Props of {@link ServiceReorderRow}. */
export interface ServiceReorderRowProps {
  row: EntryRow;
  /** Not draggable now (e.g. while its name is edited). */
  disabled?: boolean;
  /** The row, given its shared reorder row. */
  children: (reorder: ReorderRow) => React.ReactNode;
}

/**
 * A service row in the user's order (#9278): the shared reorder row, which
 * takes only drags from the rows of its own place (kind, offline agent,
 * folder). A chained hop is not dragged: it goes with its parent.
 */
export function ServiceReorderRow({ row, disabled = false, children }: ServiceReorderRowProps) {
  const slot = serviceSlot(row);
  const reorder = useReorderRow({
    id: row.entry.model.id,
    type: SERVICE_REORDER_TYPE[row.entry.model.kind],
    // Where it stands, for a drop into another folder of its group (#9278).
    data: { slot, folderId: row.folderId ?? null, inAgent: row.inAgent ?? null },
    accepts: (dragged) => slot !== undefined && dragged.slot === slot,
    disabled: disabled || slot === undefined,
  });
  return <>{children(reorder)}</>;
}
