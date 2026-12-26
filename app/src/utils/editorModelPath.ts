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
 * zoom overlay) gets the same one. The model outlives a re-mount of the tab's
 * editor and is disposed when the tab closes (#9227, see
 * {@link isEditorModelOfTab}).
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

/**
 * Whether a Monaco model URI path belongs to the editor tab `tabId` (#9227):
 * any of the paths {@link editorModelPath} gave the tab, including one under a
 * file name the tab no longer shows (after a rename or Save As).
 *
 * Monaco parses a scheme-less `path` as a `file` URI, which adds a leading `/`
 * and decodes percent escapes, so both spellings of the tab id are accepted.
 *
 * @param uriPath - The model's `uri.path`.
 * @param tabId - The editor tab's id.
 */
export function isEditorModelOfTab(uriPath: string, tabId: string): boolean {
  const path = uriPath.replace(/^\/+/, "");
  return [tabId, encodeURIComponent(tabId)].some(
    (id) => path.startsWith(`tab/${id}/`) || path === `scratch/${id}`
  );
}
