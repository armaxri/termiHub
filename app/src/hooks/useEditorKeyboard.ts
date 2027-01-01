import { useCallback, type KeyboardEvent } from "react";
import { isImeComposing } from "../utils/imeComposition";
import { commitFieldThen, handleSaveShortcut } from "./useSaveShortcut";

/** Input `type`s that submit on Enter — single-line free-text entry only. */
const TEXT_ENTRY_TYPES = new Set(["text", "number", "password", "email", "search", "tel", "url"]);

/** Options for {@link useEditorKeyboard}. */
export interface EditorKeyboardOptions {
  /** Run the form's primary action (Enter from a single-line text input). */
  onSubmit: () => void;
  /** Dismiss/cancel the form (Escape). */
  onCancel: () => void;
  /**
   * Run the editor's Save (not its primary action when that is "Save and
   * connect"): the app's Save shortcut, Cmd+S / Ctrl+S, from any field
   * (#10061). Should click the Save button, so a refused Save gives the same
   * feedback as a click. Without it the shortcut is left alone.
   */
  onSave?: () => void;
  /**
   * When `false`, Enter is a no-op (mirrors a disabled primary button). Escape
   * still cancels. Defaults to `true`.
   */
  canSubmit?: boolean;
  /**
   * CSS selector for containers whose inputs are exempt from Enter-submit —
   * used for list/repeatable fields (e.g. the jump-host list) whose own inputs
   * should not save the whole form.
   */
  exemptSelector?: string;
}

/** True for a single-line free-text input (the fields that submit on Enter). */
function isTextEntry(target: EventTarget | null): target is HTMLInputElement {
  if (!(target instanceof HTMLInputElement)) return false;
  return TEXT_ENTRY_TYPES.has((target.type || "text").toLowerCase());
}

/**
 * Standard keyboard behaviour for the tab-based editors (Connection, Tunnel):
 * **Enter** from a single-line text input runs the primary action,
 * **Escape** cancels, and the Save shortcut runs `onSave` from any field (see
 * `handleSaveShortcut`). Before Enter or Save acts, the focused field is
 * committed as leaving it would (its blur work, e.g. a Host split, runs first). Multi-line (`<textarea>`), non-text inputs (checkbox,
 * radio, …), and inputs inside an `exemptSelector` container never submit, so
 * list/repeatable fields keep their own Enter semantics. Neither key acts
 * while an IME is composing (see {@link isImeComposing}).
 *
 * Returns an `onKeyDown` handler to spread onto the editor's root element. A
 * scoped handler (rather than a native `<form>`) avoids turning the editors'
 * many descendant `<button>`s into implicit submit buttons.
 */
export function useEditorKeyboard({
  onSubmit,
  onCancel,
  onSave,
  canSubmit = true,
  exemptSelector,
}: EditorKeyboardOptions): (e: KeyboardEvent) => void {
  return useCallback(
    (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // An IME owns Enter (confirm candidate) and Escape (discard preedit)
      // while composing — including WebKit's post-compositionend keydown (#3767).
      if (isImeComposing(e)) return;
      if (onSave && handleSaveShortcut(e, onSave)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
        return;
      }

      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target;
        if (!isTextEntry(target)) return;
        if (exemptSelector && target.closest(exemptSelector)) return;
        if (!canSubmit) return;
        e.preventDefault();
        commitFieldThen(target, onSubmit);
      }
    },
    [onSubmit, onCancel, onSave, canSubmit, exemptSelector]
  );
}
