import { useCallback, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { eventMatchesSingleBinding, withActionAccelerator } from "@/services/keybindings";
import { isImeComposing } from "@/utils/imeComposition";

/**
 * The one Save shortcut of the app (#10061): the file editor's **Save file**
 * action (`editor-save`), <kbd>Cmd</kbd>+<kbd>S</kbd> on macOS and
 * <kbd>Ctrl</kbd>+<kbd>S</kbd> elsewhere by default. Every tab editor with a
 * Save answers to the same binding, so a rebind in Settings ▸ Keyboard moves
 * Save everywhere at once.
 */
const SAVE_SHORTCUT_ACTION = "editor-save";

/** Whether `e` is the Save shortcut (the user's binding or the platform default). */
function isSaveShortcut(e: KeyboardEvent): boolean {
  return eventMatchesSingleBinding(e.nativeEvent, SAVE_SHORTCUT_ACTION);
}

/** A Save button's tooltip: its label with the Save shortcut, e.g. "Save (Ctrl+S)". */
export function saveShortcutTooltip(label: string): string {
  return withActionAccelerator(label, SAVE_SHORTCUT_ACTION);
}

/**
 * Run `action` as if the user had left the field they are typing in first: the
 * focused text field is blurred (synchronously flushed, so its blur work — a
 * Host field splitting `ops@db01:2222` — is in the state `action` reads), the
 * action runs, and focus comes back to the field when nothing else took it.
 */
export function commitFieldThen(target: EventTarget | null, action: () => void): void {
  const field =
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    target === document.activeElement
      ? target
      : null;
  if (field) flushSync(() => field.blur());
  action();
  if (field?.isConnected && (!document.activeElement || document.activeElement === document.body)) {
    field.focus();
  }
}

/**
 * Handle the Save shortcut for a tab editor: when `e` is the Save key, run
 * `onSave` from any field (single- or multi-line) and consume the key, so
 * neither the browser nor a global app shortcut that shares the key gets it.
 * `onSave` should click the editor's Save button, so a refused Save gives the
 * same feedback as a click. Returns whether the key was the Save shortcut.
 */
export function handleSaveShortcut(e: KeyboardEvent, onSave: () => void): boolean {
  if (e.defaultPrevented || isImeComposing(e)) return false;
  if (!isSaveShortcut(e)) return false;
  // A dialog the editor opened is a React child but not inside its element: a
  // key pressed there bubbles here through the portal, yet is not this Save's.
  if (e.target instanceof Node && !e.currentTarget.contains(e.target)) return false;
  e.preventDefault();
  e.stopPropagation();
  // A repeat from a held key saves once.
  if (e.repeat) return true;
  commitFieldThen(e.target, onSave);
  return true;
}

/**
 * The Save shortcut as an `onKeyDown` handler for an editor's root element
 * (#10061). Editors with Enter/Escape handling get it through
 * `useEditorKeyboard`'s `onSave` instead; both run {@link handleSaveShortcut}.
 */
export function useSaveShortcut(onSave: () => void): (e: KeyboardEvent) => void {
  return useCallback(
    (e: KeyboardEvent) => {
      handleSaveShortcut(e, onSave);
    },
    [onSave]
  );
}
