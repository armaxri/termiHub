// Generated from the Rust `KeybindingOverrideEntry`
// (`app/src-tauri/src/connection/settings.rs`) via ts-rs (#3088).
export type { KeybindingOverrideEntry } from "./generated/KeybindingOverrideEntry";

/** A single key combination (e.g., Ctrl+Shift+C). */
export interface KeyCombo {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** Categories for grouping shortcuts in the overlay and settings. */
export type ShortcutCategory =
  | "general"
  | "connections"
  | "clipboard"
  | "terminal"
  | "navigation"
  | "tab-groups"
  | "editor"
  | "remote-desktop"
  | "network-tools"
  | "help";

/**
 * Where an action is allowed to fire, relative to the active tab's content.
 *
 * - `global` — fires regardless of which tab is active (new terminal, split,
 *   zoom, switch tab, settings, sidebar, …). This is the default when omitted.
 * - `terminal` — fires only when the active tab is a terminal (find/clear).
 * - `editor-delegated` — when an editor or input surface is focused the global
 *   handler steps aside so the focused widget receives the key (copy, paste,
 *   select-all, …); it may still fire in non-editor contexts.
 * - `yields-to-terminal` — fires everywhere except while a terminal has focus:
 *   there the key is passed through to the running program instead (F6 for
 *   Midnight Commander and friends, #4773). Elsewhere it behaves like `global`.
 * - `remote-desktop` — never fires through the global shortcut engine; the
 *   focused remote-desktop canvas reads the binding directly (the keyboard
 *   release chord, #4524), because the canvas swallows every key first.
 * - `file-browser` — never fires through the global shortcut engine; a focused
 *   file browser or transfer pane matches it itself (edit path, #5540).
 * - `editor` — never fires through the global shortcut engine; a focused file
 *   editor matches it itself, before Monaco sees the key (Save, Find, #8666).
 */
export type ShortcutScope =
  | "global"
  | "terminal"
  | "editor-delegated"
  | "yields-to-terminal"
  | "remote-desktop"
  | "file-browser"
  | "editor";

/** A default keybinding definition with platform-specific defaults. */
export interface KeyBinding {
  /** Unique action identifier (e.g., "toggle-sidebar"). */
  action: string;
  /** Human-readable label. */
  label: string;
  /** Group for display in overlay/settings. */
  category: ShortcutCategory;
  /** Default key combo for macOS. `null` means the action ships unbound. */
  macDefault: KeyCombo | KeyCombo[] | null;
  /** Default key combo for Windows/Linux. `null` means the action ships unbound. */
  winLinuxDefault: KeyCombo | KeyCombo[] | null;
  /**
   * Additional single-combo defaults for macOS that trigger the same action
   * (e.g. Cmd+Shift+P besides Cmd+P for the command palette, #5084). They are
   * active only while the action has no user override: rebinding or unbinding
   * the action replaces every default, and reset restores them.
   */
  macAlternates?: KeyCombo[];
  /** Additional single-combo defaults for Windows/Linux (see {@link macAlternates}). */
  winLinuxAlternates?: KeyCombo[];
  /** Whether the user can rebind this shortcut. */
  configurable: boolean;
  /**
   * Where this action is allowed to fire, relative to the active tab.
   * Defaults to `"global"` when omitted.
   */
  scope?: ShortcutScope;
  /**
   * The binding is a modifier-only chord (e.g. Ctrl+Alt+Shift, stored with an
   * empty `key`) rather than key + modifiers. The recorder then captures the
   * held modifiers and requires at least two of them (#4524).
   */
  modifierOnly?: boolean;
  /**
   * The user-facing action this binding is a second key for (#6478): a pair
   * where one key yields to a focused terminal and the other works there too
   * (F1 and Ctrl+F1). Settings keeps one row per binding so each key can be
   * changed; the shortcuts overlay lists the pair once, on this action's row.
   */
  sameActionAs?: string;
  /**
   * The action's name where it is listed once, without telling its keys apart
   * (the shortcuts overlay, the command palette). Defaults to {@link label}.
   */
  displayLabel?: string;
  /**
   * Names the action had before it got one name everywhere (#8735). Never
   * shown; the command palette and the Keyboard page's search still find the
   * action by them.
   */
  formerLabels?: readonly string[];
}

/** A user override for a keybinding. */
export interface KeybindingOverride {
  action: string;
  combo: KeyCombo | KeyCombo[];
}
