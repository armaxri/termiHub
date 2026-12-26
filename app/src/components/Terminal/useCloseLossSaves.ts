import { useCallback, useRef, useState } from "react";
import { saveEditorTab } from "@/utils/editorSave";

/** The saves a close dialog ran on its unsaved editors (#9148). */
export interface CloseLossSaves {
  /** Editor tabs saved since the dialog opened: their rows leave the loss. */
  saved: ReadonlySet<string>;
  /** Editor tabs whose save is running. */
  pending: ReadonlySet<string>;
  /** Why an editor's last save did not write, by tab id. */
  errors: Readonly<Record<string, string>>;
  /** Whether any save is running: the dialog's actions wait for it. */
  busy: boolean;
  /** Save one editor through its own save; resolves whether it wrote. */
  save: (tabId: string) => Promise<boolean>;
  /**
   * Save every editor of `tabIds` not saved yet, one after another. Resolves
   * `true` only when all of them wrote; a failed one keeps its row and reason.
   */
  saveAll: (tabIds: readonly string[]) => Promise<boolean>;
}

/**
 * The per-row Save and "Save all" of the shared close loss list (#9148). Each
 * save runs the editor's own save (`saveEditorTab`), the one its single-tab
 * "Save and close" runs. Mount it with the dialog of one close request (key the
 * dialog by request), so a new close starts with nothing saved.
 */
export function useCloseLossSaves(): CloseLossSaves {
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  // Read by saveAll between awaits, so a row saved meanwhile is not saved twice.
  const savedRef = useRef<Set<string>>(new Set());

  const save = useCallback(async (tabId: string): Promise<boolean> => {
    if (savedRef.current.has(tabId)) return true;
    setPending((p) => new Set(p).add(tabId));
    setErrors(({ [tabId]: _cleared, ...rest }) => rest);
    const result = await saveEditorTab(tabId);
    setPending((p) => {
      const next = new Set(p);
      next.delete(tabId);
      return next;
    });
    if (result.saved) {
      savedRef.current.add(tabId);
      setSaved(new Set(savedRef.current));
      return true;
    }
    setErrors((e) => ({ ...e, [tabId]: result.reason }));
    return false;
  }, []);

  const saveAll = useCallback(
    async (tabIds: readonly string[]): Promise<boolean> => {
      let allSaved = true;
      for (const tabId of tabIds) {
        if (!(await save(tabId))) allSaved = false;
      }
      return allSaved;
    },
    [save]
  );

  return { saved, pending, errors, busy: pending.size > 0, save, saveAll };
}
