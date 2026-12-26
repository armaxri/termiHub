/**
 * The Monaco model path of a file-editor tab's buffer (#9225).
 *
 * `@monaco-editor/react` reuses an existing model whose URI matches the
 * editor's `path` (`getModel(path) || createModel(...)`). A path built from the
 * file name alone made two tabs with the same name (`config.yml` on two hosts)
 * share one buffer: the second tab showed the first file's text, an edit showed
 * in both, and Save wrote one file's text into the other.
 *
 * The buffer's identity is therefore the tab: every editor tab gets its own
 * model, and every editor instance of the same tab (the in-panel editor and its
 * zoom overlay, which mounts with `keepModel`) gets the same one. Anything that
 * must find a tab's live buffer again, such as keeping unsaved edits when a tab
 * moves (#9227), should look it up through this function.
 *
 * - A file tab's path ends in the file name, so the model URI still names the
 *   file. A changed file name (a rename or Save As) gives a new model.
 * - A scratch tab's path omits the name, so its model (and undo history) stays
 *   the same when Save As gives the buffer a name.
 *
 * @param tabId - The editor tab's id.
 * @param fileName - The file's base name.
 * @param scratch - Whether the tab is an unsaved scratch buffer.
 * @returns The `path` to hand to the Monaco `<Editor>`.
 */
export function editorModelPath(tabId: string, fileName: string, scratch: boolean): string {
  const tab = encodeURIComponent(tabId);
  return scratch ? `scratch/${tab}` : `tab/${tab}/${fileName}`;
}
