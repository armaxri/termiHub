import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  InlineRenameCancelReason,
  InlineRenameInputProps,
} from "@/components/ui/InlineRenameInput";
import { tf } from "@/i18n/catalog";

/** Options of {@link useInlineRename}. */
export interface InlineRenameOptions {
  /** Save the new name of item `id`. */
  rename: (id: string, name: string) => void | Promise<unknown>;
  /** Reject a name (e.g. one another item already uses), or `null` to accept it. */
  validate?: (id: string, name: string) => string | null;
  /** Put keyboard focus back on the row of item `id`. */
  focusRow: (id: string) => void;
}

/** What {@link useInlineRename} gives a list. */
export interface InlineRename {
  /** The item whose row shows the rename field, or `null`. */
  renamingId: string | null;
  /** Start renaming item `id` (F2, or the menu's "Rename"). */
  start: (id: string) => void;
  /**
   * The field's props for the row of item `id` while it is being renamed
   * (pass them to the row's `rename` prop), otherwise `undefined`.
   * `emptyName` is what clearing the field saves (the item's automatic name);
   * without it an empty name is rejected.
   */
  fieldFor: (id: string, name: string, emptyName?: string) => InlineRenameInputProps | undefined;
}

/**
 * Inline rename for a list of saved items with stable ids (#7908): F2 or the
 * row menu's "Rename" turn one row's name into an `InlineRenameInput`. Enter
 * saves, Escape cancels, and focus goes back to the row either way (not after
 * a blur: the user put focus somewhere else).
 */
export function useInlineRename({ rename, validate, focusRow }: InlineRenameOptions): InlineRename {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [refocusId, setRefocusId] = useState<string | null>(null);
  // Mirrors `renamingId` synchronously, so a blur racing a save is ignored.
  const renamingRef = useRef<string | null>(null);
  const optionsRef = useRef({ rename, validate, focusRow });
  optionsRef.current = { rename, validate, focusRow };

  const start = useCallback((id: string) => {
    renamingRef.current = id;
    setRefocusId(null);
    setRenamingId(id);
  }, []);

  const finish = useCallback((id: string, refocus: boolean) => {
    if (renamingRef.current !== id) return false;
    renamingRef.current = null;
    setRenamingId(null);
    setRefocusId(refocus ? id : null);
    return true;
  }, []);

  // Focus the row once it shows its name again.
  useEffect(() => {
    if (renamingId !== null || refocusId === null) return;
    optionsRef.current.focusRow(refocusId);
    setRefocusId(null);
  }, [renamingId, refocusId]);

  const fieldFor = useCallback(
    (id: string, name: string, emptyName?: string): InlineRenameInputProps | undefined => {
      if (renamingId !== id) return undefined;
      return {
        initialName: name,
        emptyName,
        ariaLabel: tf("rowMenu.renameLabel", { name }),
        validate: (next) => optionsRef.current.validate?.(id, next) ?? null,
        onConfirm: (next) => {
          if (finish(id, true)) void optionsRef.current.rename(id, next);
        },
        onCancel: (reason: InlineRenameCancelReason) => {
          finish(id, reason !== "blur");
        },
      };
    },
    [renamingId, finish]
  );

  return useMemo(() => ({ renamingId, start, fieldFor }), [renamingId, start, fieldFor]);
}
