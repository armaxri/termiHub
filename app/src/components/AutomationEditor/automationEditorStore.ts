import { create } from "zustand";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { Automation } from "@/types/generated/Automation";

/**
 * A step to land on when the editor opens (#8295): opened, with its parents,
 * scrolled into view and its first field focused.
 */
export interface EditorStepTarget {
  /**
   * The step's path, as the rows name it: `2` for the third step, `2-then-1`
   * for the second step of its "Then" branch.
   */
  path: string;
  /** Why the last run failed there, shown at the top of the step until it is edited. */
  note?: string;
}

/** What else {@link AutomationEditorState.open} can be told. */
export interface OpenEditorOptions {
  /** Land on this step instead of at the top. */
  step?: EditorStepTarget;
  /** Land on its triggers, opened, its first hotkey focused (#9776). */
  triggers?: boolean;
}

/** The automation the editor is open on, as it was when it opened. */
export interface EditedAutomation {
  automation: Automation;
  /** Not stored yet. */
  isNew: boolean;
  /** The step it opened on, if one was named. */
  step?: EditorStepTarget;
  /** It opened on its triggers (#9776). */
  triggers?: boolean;
}

/** Which automation the app-level editor is open on (#5818, slice 8). */
export interface AutomationEditorState {
  editing: EditedAutomation | null;
  /** Open the editor, unless it is open on another automation; at a step, if named. */
  open: (automation: Automation, isNew: boolean, options?: OpenEditorOptions) => void;
  close: () => void;
  /**
   * The editor has stepped aside, with its draft, for the settings. A bar
   * above the terminals brings it back.
   */
  aside: boolean;
  setAside: (aside: boolean) => void;
}

/**
 * The open editor. Kept outside the sidebar that opens it: while "Record steps"
 * hides the editor, its draft must outlive a switch to another sidebar view.
 */
export const useAutomationEditor = create<AutomationEditorState>((set, get) => ({
  editing: null,
  open: (automation, isNew, options) => {
    if (get().editing && useAppStore.getState().recording?.intoEditor != null) {
      // toast-policy: explains-outcome — the editor does not open, and this says why
      toast.info("Stop the recording into the open automation first");
      return;
    }
    // Its draft is not lost to another automation.
    if (get().aside) set({ aside: false });
    else if (!get().editing)
      set({
        editing: {
          automation,
          isNew,
          ...(options?.step ? { step: options.step } : {}),
          ...(options?.triggers ? { triggers: true } : {}),
        },
      });
    // A failed run's toast can ask for another one while an editor is open (#6026).
    else if (get().editing?.automation.id !== automation.id)
      // toast-policy: explains-outcome — the editor does not open, and this says why
      toast.info("Save or close the open automation first");
  },
  close: () => set({ editing: null, aside: false }),
  aside: false,
  setAside: (aside) => set({ aside }),
}));
