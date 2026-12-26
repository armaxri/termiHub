/**
 * "Open this file at line:col" requests for the editor (#8834).
 *
 * A terminal path link (`src/main.rs:42:7`) opens a file and asks the editor
 * to put the cursor on that line and column. A request names its file by
 * {@link editorRevealKey}: the path, plus the session for a remote file
 * (#8872), so a remote file never takes a local file's request. The editor
 * tab may not be mounted yet (it loads the file first), or it may already be
 * open. A request is therefore handed straight to a mounted editor of that file, or kept until
 * one mounts and takes it.
 */

/** A position in a file, 1-based. */
export interface EditorRevealTarget {
  line: number;
  col?: number;
}

/** The parts of a Monaco editor a reveal needs. */
export interface RevealableEditor {
  setPosition?: (position: { lineNumber: number; column: number }) => void;
  revealPositionInCenter?: (position: { lineNumber: number; column: number }) => void;
  focus?: () => void;
}

/**
 * The key of a reveal request for `filePath`: the path for a local file, the
 * session and path for a file read through session `sessionId` (#8872).
 */
export function editorRevealKey(filePath: string, sessionId?: string | null): string {
  return sessionId ? `${sessionId}\n${filePath}` : filePath;
}

const pending = new Map<string, EditorRevealTarget>();
/** A mounted editor's handler; returns `false` when it cannot show the target yet. */
type RevealListener = (target: EditorRevealTarget) => boolean;

const listeners = new Map<string, Set<RevealListener>>();

/**
 * Ask the editor of local file `filePath` to show `target`. A mounted editor
 * of that file gets it now; otherwise (or while it is still loading) the
 * next editor of it to mount takes it.
 */
export function requestEditorReveal(filePath: string, target: EditorRevealTarget): void {
  let handled = false;
  listeners.get(filePath)?.forEach((listener) => {
    if (listener(target)) handled = true;
  });
  if (!handled) pending.set(filePath, target);
}

/** Take (and forget) the waiting request for `filePath`, if any. */
export function takeEditorReveal(filePath: string): EditorRevealTarget | null {
  const target = pending.get(filePath) ?? null;
  pending.delete(filePath);
  return target;
}

/** Hear the requests for `filePath` while an editor of it is mounted. Returns the unsubscribe. */
export function subscribeEditorReveal(filePath: string, listener: RevealListener): () => void {
  let set = listeners.get(filePath);
  if (!set) {
    set = new Set();
    listeners.set(filePath, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(filePath);
  };
}

/** Put `editor`'s cursor on `target`, scroll it into the middle and focus the editor. */
export function revealInEditor(editor: RevealableEditor, target: EditorRevealTarget): void {
  const position = { lineNumber: Math.max(1, target.line), column: Math.max(1, target.col ?? 1) };
  editor.setPosition?.(position);
  editor.revealPositionInCenter?.(position);
  editor.focus?.();
}
