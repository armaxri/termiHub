import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
 *
 * `initiallyTicked` ticks only those ids when the dialog opens (#9198: the
 * theme export starts with the theme in use); when absent, or when none of its
 * ids is in the list, everything starts ticked.
 */
export function useExportPick(
  ids: readonly string[],
  open: boolean,
  initiallyTicked?: readonly string[]
): ExportPick {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(NONE);
  // Read at open time only: a later change of the list or the start ticks
  // must not undo what the user ticked.
  const start = useRef({ ids, initiallyTicked });
  start.current = { ids, initiallyTicked };
  useEffect(() => {
    const { ids: all, initiallyTicked: ticked } = start.current;
    const keep = new Set(ticked ?? []);
    setUnticked(all.some((id) => keep.has(id)) ? new Set(all.filter((id) => !keep.has(id))) : NONE);
  }, [open]);
  const selected = useMemo(() => new Set(ids.filter((id) => !unticked.has(id))), [ids, unticked]);
  const setSelected = useCallback(
    (next: ReadonlySet<string>) => setUnticked(new Set(ids.filter((id) => !next.has(id)))),
    [ids]
  );
  const picked = useMemo(() => pickedIds(ids, selected), [ids, selected]);
  return { selected, setSelected, picked };
}
