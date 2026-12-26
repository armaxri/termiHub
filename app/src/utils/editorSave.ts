/**
 * The save of an open editor tab, reachable from outside the editor (#9148).
 *
 * A single tab's close asks "Save and close" in the editor's own
 * `UnsavedChangesDialog`. A bulk close (a panel, a group, "Close others", a
 * workspace launch, a window close, Quit) lists every unsaved editor it would
 * discard and offers Save on each row and "Save all and close". Those saves are
 * the editors' own: each mounted editor registers here the same save its
 * "Save and close" runs (file, connection, tunnel, file server, workspace
 * editors and the Settings panel), so the close dialogs never save by
 * another route.
 */
import { errorMessage } from "@/utils/errorMessage";

/** What one editor's save came to. */
export type EditorSaveResult =
  | { saved: true }
  | {
      saved: false;
      reason: string;
      /**
       * Set when the save stopped to ask in the editor (#9254): the file
       * changed on disk, or a sudo save wants the password. Resolves with what
       * the save came to once that question is answered, so a close dialog
       * steps aside while the question is up and its row shows the answer.
       */
      answered?: Promise<EditorSaveResult>;
    };

/** An editor's save: resolves once written, or says why it did not write. */
export type EditorSave = () => Promise<EditorSaveResult>;

/** Said when the tab's editor is not mounted, so nothing can save it from here. */
export const EDITOR_SAVE_UNAVAILABLE = "Open the editor to save it.";

/** Said when the form still misses a value it needs before it can save. */
export const SAVE_NEEDS_FIELDS = "Fill in what it still needs in the editor first.";

/** Said when the editor's save ran but did not write; the editor shows why. */
export const SAVE_FAILED = "Couldn't save. The editor says why.";

/** Said when the editor's question was cancelled, so nothing was written. */
export const SAVE_QUESTION_CANCELLED = "Not saved. The editor's question was cancelled.";

/** Said when the editor reloaded the file from disk instead of saving it. */
export const SAVE_RELOADED_INSTEAD = "Not saved. The editor reloaded the file from disk.";

/** Said when the editor opened Compare instead of saving. */
export const SAVE_COMPARING_INSTEAD = "Not saved. The editor compares the two versions.";

/** Said when the editor saves a copy instead of the file. */
export const SAVE_COPY_INSTEAD = "Not saved. The editor saves a copy instead.";

const saves = new Map<string, EditorSave>();

/**
 * Register `save` as the save of editor tab `tabId`. Returns the matching
 * unregister, which leaves a newer registration of the same tab alone.
 */
export function registerEditorSave(tabId: string, save: EditorSave): () => void {
  saves.set(tabId, save);
  return () => {
    if (saves.get(tabId) === save) saves.delete(tabId);
  };
}

/**
 * Save editor tab `tabId` through its own save. A save that throws, or a tab
 * with no mounted editor, resolves to `saved: false` with the reason.
 */
export async function saveEditorTab(tabId: string): Promise<EditorSaveResult> {
  const save = saves.get(tabId);
  if (!save) return { saved: false, reason: EDITOR_SAVE_UNAVAILABLE };
  try {
    return await save();
  } catch (err) {
    return { saved: false, reason: errorMessage(err) };
  }
}
