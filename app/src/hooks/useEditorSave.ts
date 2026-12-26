import { useEffect, useRef } from "react";
import { registerEditorSave, type EditorSave } from "@/utils/editorSave";

/**
 * Register `save` as editor tab `tabId`'s save for the bulk close dialogs
 * (#9148) while the editor is mounted. The latest `save` is always the one
 * called, so the editor can pass a fresh closure each render.
 */
export function useEditorSave(tabId: string, save: EditorSave): void {
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => registerEditorSave(tabId, () => latest.current()), [tabId]);
}
