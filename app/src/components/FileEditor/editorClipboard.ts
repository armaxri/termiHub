import "@/utils/monacoEnvironment";
import type * as monaco from "monaco-editor";

/**
 * Cut, Copy, Paste and Select all of the file editor's context menu (#8666),
 * through the app's clipboard (the same as the terminal's menu), not the
 * webview's: a paste the page starts itself is refused or asks first in some
 * webviews.
 */

/** The text of the editor's non-empty selections, one per line. */
export function editorSelectionText(editor: monaco.editor.ICodeEditor): string {
  const model = editor.getModel();
  if (!model) return "";
  return (editor.getSelections() ?? [])
    .filter((selection) => !selection.isEmpty())
    .map((selection) => model.getValueInRange(selection))
    .join(model.getEOL());
}

/** Replace every selection with `text`, as one undo step. */
function replaceSelections(editor: monaco.editor.ICodeEditor, source: string, text: string): void {
  const selections = editor.getSelections() ?? [];
  editor.pushUndoStop();
  editor.executeEdits(
    source,
    selections.map((range) => ({ range, text, forceMoveMarkers: true }))
  );
  editor.pushUndoStop();
}

/** Copy the selection to the clipboard. */
export async function copyEditorSelection(
  editor: monaco.editor.ICodeEditor,
  writeText: (text: string) => Promise<void>
): Promise<void> {
  const text = editorSelectionText(editor);
  if (text) await writeText(text);
  editor.focus();
}

/** Copy the selection to the clipboard, then remove it from the file. */
export async function cutEditorSelection(
  editor: monaco.editor.ICodeEditor,
  writeText: (text: string) => Promise<void>
): Promise<void> {
  const text = editorSelectionText(editor);
  if (!text) return;
  await writeText(text);
  replaceSelections(editor, "termihub-cut", "");
  editor.focus();
}

/** Put the clipboard's text in place of the selection. */
export async function pasteIntoEditor(
  editor: monaco.editor.ICodeEditor,
  readText: () => Promise<string>
): Promise<void> {
  const text = await readText();
  if (text) replaceSelections(editor, "termihub-paste", text);
  editor.focus();
}

/** Select the whole file. */
export function selectAllInEditor(editor: monaco.editor.ICodeEditor): void {
  const model = editor.getModel();
  if (!model) return;
  editor.setSelection(model.getFullModelRange());
  editor.focus();
}
