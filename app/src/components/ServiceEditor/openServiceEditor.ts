import { useAppStore } from "@/store/appStore";
import type { ServiceKind } from "@/utils/serviceModel";
import { useEditorViews, type EditorView } from "./editorView";

/**
 * Open the editor of service `kind`/`id` on `view` (#6028, slice 9): its
 * Settings ("Edit") or its Activity. A row's menu and the command palette
 * (#8419) both open it here, so they land on the same tab.
 */
export function openServiceEditor(kind: ServiceKind, id: string, view: EditorView): void {
  useEditorViews.getState().show(id, view);
  const store = useAppStore.getState();
  if (kind === "tunnel") store.openTunnelEditorTab(id);
  else store.openServerEditorTab(id);
}
