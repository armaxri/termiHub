import { useAppStore, getActiveTab } from "@/store/appStore";
import {
  DEFAULT_BINDINGS,
  eventMatchesSingleBinding,
  formatBindingForDisplay,
} from "@/services/keybindings";
import type { KeyCombo } from "@/types/keybindings";

/**
 * The file editor's commands as app actions (#8666): Save, Find, Replace and
 * Go to line live in the keybinding table (scope `editor`), so they show in the
 * command palette while an editor tab is active and can be rebound in Settings
 * ▸ Keyboard. The focused editor matches their keys before Monaco does
 * ({@link handleEditorShortcut}); the palette and the editor's context menu run
 * them through {@link runEditorCommand}. One implementation for all three.
 *
 * This module holds no Monaco code (the editor is code-split out of the main
 * bundle): each mounted editor registers an {@link EditorCommandTarget} that
 * drives its own Monaco instance.
 */

/** The editor actions, in the order the palette and the docs list them. */
export const EDITOR_COMMAND_ACTIONS = [
  "editor-save",
  "editor-find",
  "editor-replace",
  "editor-go-to-line",
  "editor-revert",
] as const;

export type EditorCommandAction = (typeof EDITOR_COMMAND_ACTIONS)[number];

/** The actions the app implements itself, not through a Monaco command. */
type AppEditorAction = "editor-save" | "editor-revert";

/** Monaco's own command behind each action that Monaco implements. */
export const MONACO_COMMAND_OF: Record<Exclude<EditorCommandAction, AppEditorAction>, string> = {
  "editor-find": "actions.find",
  "editor-replace": "editor.action.startFindReplaceAction",
  "editor-go-to-line": "editor.action.gotoLine",
};

/** One mounted file editor, as the commands drive it. */
export interface EditorCommandTarget {
  /** The editor tab this editor belongs to. */
  tabId: string;
  /** The editor's root element, to tell which editor a key press came from. */
  getDomNode: () => HTMLElement | null;
  /** Whether a zoomed copy of this tab owns the editor right now. */
  isSuperseded: () => boolean;
  /** Focus the editor and run one of Monaco's commands on it. */
  runMonacoCommand: (commandId: string) => void;
  /** Save the file, the same as the toolbar's Save. */
  save: () => void;
  /**
   * Revert to saved (#9233): discard the unsaved edits and load the file again,
   * the same undoable reload as the "changed on disk" banner's "Reload from
   * disk", so one Undo brings the edits back.
   */
  revert: () => void;
  /** Why Revert to saved is off right now ("No unsaved changes"), or `null`. */
  revertUnavailableReason: () => string | null;
}

const targets = new Set<EditorCommandTarget>();

/** Register a mounted editor; returns the call that unregisters it. */
export function registerEditorCommandTarget(target: EditorCommandTarget): () => void {
  targets.add(target);
  return () => {
    targets.delete(target);
  };
}

/**
 * The editor of the active tab, or `null` when the active tab is not a file
 * editor. A zoomed tab has two editors; the zoomed one is the one in use.
 */
export function activeEditorTarget(): EditorCommandTarget | null {
  const tab = getActiveTab(useAppStore.getState());
  if (!tab || tab.contentType !== "editor") return null;
  let fallback: EditorCommandTarget | null = null;
  for (const target of targets) {
    if (target.tabId !== tab.id) continue;
    if (!target.isSuperseded()) return target;
    fallback = target;
  }
  return fallback;
}

/** Whether the active tab is a file editor with an editor to run commands on. */
export function hasActiveEditor(): boolean {
  return activeEditorTarget() !== null;
}

/** Run an editor action on `target`. */
export function runEditorCommand(action: EditorCommandAction, target: EditorCommandTarget): void {
  if (action === "editor-save") {
    target.save();
    return;
  }
  if (action === "editor-revert") {
    if (target.revertUnavailableReason() === null) target.revert();
    return;
  }
  target.runMonacoCommand(MONACO_COMMAND_OF[action]);
}

/**
 * Why Revert to saved is off for the active tab's editor, or `null` when it
 * can run. Without a file editor the palette does not list it.
 */
export function activeRevertUnavailableReason(): string | null {
  const target = activeEditorTarget();
  return target ? target.revertUnavailableReason() : "No file editor is active";
}

/** Run an editor action on the active tab's editor; a no-op without one. */
export function runOnActiveEditor(action: EditorCommandAction): void {
  const target = activeEditorTarget();
  if (target) runEditorCommand(action, target);
}

/** The registered editor whose element holds the event's target, or `null`. */
function targetOfEvent(event: KeyboardEvent): EditorCommandTarget | null {
  const node = event.target;
  if (!(node instanceof Node)) return null;
  for (const target of targets) {
    if (target.getDomNode()?.contains(node)) return target;
  }
  return null;
}

/**
 * Run the editor action bound to `event`'s key when the key was pressed in a
 * file editor. Called in the capture phase, before Monaco sees the key, so a
 * rebound key works and Monaco's own key for that command does not. Returns
 * whether an action ran (the event is then consumed).
 */
export function handleEditorShortcut(event: KeyboardEvent): boolean {
  const target = targetOfEvent(event);
  if (!target) return false;
  const action = EDITOR_COMMAND_ACTIONS.find((a) => eventMatchesSingleBinding(event, a));
  if (!action) return false;
  event.preventDefault();
  event.stopPropagation();
  runEditorCommand(action, target);
  return true;
}

/** A key as `docs/keyboard-shortcuts.md` writes it: `<kbd>Cmd</kbd>+<kbd>S</kbd>`. */
function kbd(combo: KeyCombo | KeyCombo[] | null, mac: boolean): string {
  if (!combo) return "Not set";
  return formatBindingForDisplay(combo, mac)
    .split("+")
    .map((part) => `<kbd>${part}</kbd>`)
    .join("+");
}

/**
 * The rows of the "File editor keys" table in `docs/keyboard-shortcuts.md`,
 * from the default bindings (a test compares them, so the docs cannot drift).
 */
export function editorKeysMarkdownRows(): string[] {
  return EDITOR_COMMAND_ACTIONS.map((action) => {
    const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
    if (!binding) throw new Error(`No binding for ${action}`);
    return `| ${binding.label} | ${kbd(binding.macDefault, true)} | ${kbd(binding.winLinuxDefault, false)} |`;
  });
}
