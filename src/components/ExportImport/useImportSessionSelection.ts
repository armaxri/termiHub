import { useCallback, useMemo, useState } from "react";
import type { MobaxtermSession } from "@/types/connection";

/** The selection of the PuTTY / MobaXterm import preview (#6812). */
export interface ImportSessionSelection {
  /** Keys of the sessions Import creates: ticked new ones and ticked copies. */
  chosen: Set<string>;
  /** Start over: every new session ticked, no copies of present ones. */
  reset: (sessions: MobaxtermSession[]) => void;
  /** Tick or untick one session. */
  toggle: (key: string) => void;
  /** Tick every session (copies included), or untick all when all are ticked. */
  toggleAll: () => void;
  /** Import every present session again as a copy (`true`) or skip them all. */
  setCopyAll: (copy: boolean) => void;
}

/**
 * The preview's ticks, kept apart for sessions that are already in termiHub
 * (`present`, #6812): a present session is ticked only when the user asked to
 * import it again as a copy. So the default skips everything already there,
 * and changing the target folder re-evaluates which sessions those are without
 * losing the user's choices for the new ones.
 */
export function useImportSessionSelection(
  importable: MobaxtermSession[],
  present: Set<string>
): ImportSessionSelection {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copies, setCopies] = useState<Set<string>>(new Set());

  const chosen = useMemo(
    () =>
      new Set(
        importable
          .filter((s) => (present.has(s.key) ? copies.has(s.key) : selected.has(s.key)))
          .map((s) => s.key)
      ),
    [importable, present, selected, copies]
  );

  const reset = useCallback((sessions: MobaxtermSession[]) => {
    setSelected(new Set(sessions.map((s) => s.key)));
    setCopies(new Set());
  }, []);

  const toggle = useCallback(
    (key: string) => {
      const flip = (prev: Set<string>) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      };
      if (present.has(key)) setCopies(flip);
      else setSelected(flip);
    },
    [present]
  );

  const toggleAll = useCallback(() => {
    const all = chosen.size === importable.length;
    setSelected(all ? new Set() : new Set(importable.map((s) => s.key)));
    setCopies(all ? new Set() : new Set(present));
  }, [chosen, importable, present]);

  const setCopyAll = useCallback(
    (copy: boolean) => setCopies(copy ? new Set(present) : new Set()),
    [present]
  );

  return { chosen, reset, toggle, toggleAll, setCopyAll };
}
