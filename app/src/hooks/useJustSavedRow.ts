import { createContext, useContext, useEffect, useState } from "react";

import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { useSavedRows, type SavedRowList } from "@/store/savedRows";
import { clock } from "@/utils/clock";

/** The item a list saved last; `seq` tells two saves of the same item apart. */
export interface SavedRow {
  id: string;
  seq: number;
}

/**
 * The row a list marks as just saved (#5687, #7954), or `null`.
 *
 * `saved` is the item the list's editor saved last. What was saved before the
 * list mounted is not marked. Once the mark shows (`ready`: the row exists and
 * its list is open), it is unmarked after {@link ROW_JUST_SAVED_MS}, when the
 * `.ui-row--just-saved` fade in `ui/row.css` has played out. Pass the result's
 * `id` match to the row as `justSaved` (`SidebarListItem`, `rowClassName`).
 */
export function useJustSavedRow(saved: SavedRow | null, ready = true): SavedRow | null {
  const [unmarkedSeq, setUnmarkedSeq] = useState(saved?.seq ?? 0);
  const justSaved = saved && saved.seq > unmarkedSeq ? saved : null;
  useEffect(() => {
    if (!justSaved || !ready) return;
    const timer = clock.setTimeout(() => setUnmarkedSeq(justSaved.seq), ROW_JUST_SAVED_MS);
    return () => clock.clearTimeout(timer);
  }, [justSaved, ready]);
  return justSaved;
}

/**
 * The row `list` marks as just saved (#8029): {@link useJustSavedRow} on the
 * item that list's editor saved last (`markRowSaved`). `isShown` says whether
 * the saved item's row is in the list yet (a new item's row may appear a beat
 * after its save); the mark plays out only once it is.
 */
export function useJustSavedRowOf(
  list: SavedRowList,
  isShown: (id: string) => boolean = () => true
): SavedRow | null {
  const saved = useSavedRows((s) => s.saved[list]);
  return useJustSavedRow(saved, saved !== null && isShown(saved.id));
}

/**
 * The just-saved row keys of a tree (#8029): its list provides them once, and
 * each memoized row reads whether it is one, so no prop is threaded through
 * the folders between them.
 */
export const JustSavedRowsContext = createContext<readonly string[]>([]);

/** Whether the tree row keyed `key` is the one just saved (#8029). */
export function useIsJustSavedRow(key: string): boolean {
  return useContext(JustSavedRowsContext).includes(key);
}
