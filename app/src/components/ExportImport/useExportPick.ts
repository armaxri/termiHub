import { useCallback, useEffect, useMemo, useState } from "react";
import { pickedIds } from "@/utils/exportPick";

/** The ticks of an export picker, from {@link useExportPick}. */
export interface ExportPick {
  /** The ticked ids. */
  selected: ReadonlySet<string>;
  setSelected: (next: ReadonlySet<string>) => void;
  /** What to export: `null` for the whole list, else the ticked ids in list order. */
  picked: string[] | null;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The ticks of an export picker (#8203): everything ticked whenever `open`
 * changes. It keeps what the user unticked, not what is ticked, so an item that
 * appears while the dialog is open is ticked like the rest.
 */
export function useExportPick(ids: readonly string[], open: boolean): ExportPick {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(NONE);
  useEffect(() => {
    setUnticked(NONE);
  }, [open]);
  const selected = useMemo(() => new Set(ids.filter((id) => !unticked.has(id))), [ids, unticked]);
  const setSelected = useCallback(
    (next: ReadonlySet<string>) => setUnticked(new Set(ids.filter((id) => !next.has(id)))),
    [ids]
  );
  const picked = useMemo(() => pickedIds(ids, selected), [ids, selected]);
  return { selected, setSelected, picked };
}
