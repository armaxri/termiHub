import { useCallback, useEffect, useState } from "react";

import { t } from "@/i18n/catalog";

/** What a refused Save is answered with, in every editor's footer (#8327). */
export interface RefusedSave {
  /** A click on Save was refused, and the editor still cannot save. */
  refused: boolean;
  /** "Not saved. " while {@link refused}: the `lead` of `StillNeededMessage`. */
  lead: string | undefined;
  /** Say that a click on Save was refused. */
  markRefused: () => void;
}

/**
 * Whether a click on Save was refused, so the footer starts with "Not saved."
 * until the editor can save again (#8298). The connection, automation and
 * schedule editors all answer a refused Save through this one hook, so they
 * cannot drift apart (#8327).
 */
export function useRefusedSave(canSave: boolean): RefusedSave {
  const [refusedClick, setRefusedClick] = useState(false);
  // Once it can save, a refused click is history.
  useEffect(() => {
    if (canSave) setRefusedClick(false);
  }, [canSave]);
  const markRefused = useCallback(() => setRefusedClick(true), []);
  const refused = refusedClick && !canSave;
  return { refused, lead: refused ? t("server.editor.notSaved") : undefined, markRefused };
}

/**
 * A Save click: `save` when it can save, else `refuse` and no promise (#8325).
 * A refused click then never puts the Button into its success state, which an
 * async handler that resolves after refusing would.
 */
export function saveUnlessRefused(
  canSave: boolean,
  refuse: () => void,
  save: () => Promise<void>
): Promise<void> | undefined {
  if (canSave) return save();
  refuse();
  return undefined;
}
