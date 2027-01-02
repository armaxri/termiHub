import { create } from "zustand";

/** The two sub-tabs of a saved service's editor (#6028, slice 9). */
export type EditorView = "settings" | "activity";

/** A part of a service's editor that a step opens it at (#10161): who can open it. */
export type EditorField = "who";

/** A request to go to one part of a service's editor once it shows (#10161). */
export interface EditorFocusRequest {
  field: EditorField;
  /** Distinguishes repeat requests for the same part. */
  nonce: number;
}

interface EditorViews {
  /** By service id; Settings when none was chosen. */
  views: Record<string, EditorView>;
  /** By service id: the part its editor is to go to, until it went there. */
  focus: Record<string, EditorFocusRequest>;
  /** Show `view` of the editor of `id`, at `field` when one is asked for. */
  show: (id: string, view: EditorView, field?: EditorField) => void;
  /** The editor of `id` went to the part asked for. */
  focused: (id: string) => void;
}

let nextNonce = 0;

/** Which sub-tab each editor shows, for this window and this session. */
export const useEditorViews = create<EditorViews>((set) => ({
  views: {},
  focus: {},
  show: (id, view, field) =>
    set((state) => ({
      views: { ...state.views, [id]: view },
      ...(field ? { focus: { ...state.focus, [id]: { field, nonce: ++nextNonce } } } : {}),
    })),
  focused: (id) =>
    set((state) => {
      if (!(id in state.focus)) return state;
      const { [id]: _done, ...focus } = state.focus;
      return { focus };
    }),
}));

/** The sub-tab of the editor of `id`; a new service has only Settings. */
export function useEditorView(id: string | null | undefined): EditorView {
  return useEditorViews((state) => (id ? (state.views[id] ?? "settings") : "settings"));
}

/** The part the editor of `id` is to go to, while it has not (#10161). */
export function useEditorFocus(id: string | null | undefined): EditorFocusRequest | undefined {
  return useEditorViews((state) => (id ? state.focus[id] : undefined));
}
