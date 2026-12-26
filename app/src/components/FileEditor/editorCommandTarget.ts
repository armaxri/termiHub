import "@/utils/monacoEnvironment";
import * as monaco from "monaco-editor";
import { MONACO_COMMAND_OF, type EditorCommandTarget } from "@/services/editorCommands";

/** Monaco's own command palette (F1), a second palette next to the app's. */
export const MONACO_QUICK_COMMAND = "editor.action.quickCommand";

/**
 * Monaco commands whose keys the app owns (#8666): Find, Replace and Go to line
 * are app actions with rebindable keys, matched before Monaco sees the key, and
 * Monaco's F1 palette is off so the app's palette is the only one.
 */
export const APP_OWNED_MONACO_COMMANDS: readonly string[] = [
  ...Object.values(MONACO_COMMAND_OF),
  MONACO_QUICK_COMMAND,
];

let monacoKeysReleased = false;

/**
 * Remove Monaco's built-in keys for {@link APP_OWNED_MONACO_COMMANDS}, once per
 * app run. A rule `-<command>` without a key removes every key of that
 * command, so after a rebind Monaco's old key no longer opens Find, and F1 no
 * longer opens Monaco's palette. The commands themselves stay: the app runs
 * them through the editor's command API.
 */
export function releaseMonacoKeys(): void {
  if (monacoKeysReleased) return;
  monacoKeysReleased = true;
  // Optional call: component tests replace Monaco with a partial stand-in.
  monaco.editor.addKeybindingRules?.(
    APP_OWNED_MONACO_COMMANDS.map((command) => ({ keybinding: 0, command: `-${command}` }))
  );
}

/** What a mounted file editor gives its command target besides Monaco. */
export interface EditorCommandTargetOptions {
  save: () => void;
  revert: () => void;
  revertUnavailableReason: () => string | null;
  isSuperseded: () => boolean;
}

/** The command target of a mounted Monaco editor (see {@link EditorCommandTarget}). */
export function createEditorCommandTarget(
  tabId: string,
  editor: monaco.editor.IStandaloneCodeEditor,
  options: EditorCommandTargetOptions
): EditorCommandTarget {
  return {
    tabId,
    getDomNode: () => editor.getDomNode(),
    isSuperseded: options.isSuperseded,
    runMonacoCommand: (commandId) => {
      // From the palette or a menu, focus is elsewhere: Find and Go to line
      // open on the focused editor.
      editor.focus();
      editor.trigger("termihub", commandId, null);
    },
    save: options.save,
    revert: options.revert,
    revertUnavailableReason: options.revertUnavailableReason,
  };
}
