import type { ShortcutCategory, ShortcutScope } from "@/types/keybindings";

/**
 * The one order and the one set of names of the shortcut groups (#9774). The
 * shortcuts overlay, Settings ▸ Keyboard, the HTML cheat sheet and the
 * shortcut search all read them here, in sentence case, so a group has one
 * name everywhere. A new group is added here and nowhere else.
 */
export const SHORTCUT_CATEGORY_ORDER: readonly ShortcutCategory[] = [
  "general",
  "connections",
  "clipboard",
  "terminal",
  "navigation",
  "tab-groups",
  "editor",
  "remote-desktop",
  "network-tools",
  "help",
];

/** Each shortcut group's name (#9774); see {@link SHORTCUT_CATEGORY_ORDER}. */
export const SHORTCUT_CATEGORY_LABELS: Readonly<Record<ShortcutCategory, string>> = {
  general: "General",
  connections: "Connections",
  clipboard: "Clipboard",
  terminal: "Terminal",
  navigation: "Navigation / split",
  "tab-groups": "Tab groups",
  editor: "File editor",
  "remote-desktop": "Remote desktop",
  "network-tools": "Network tools",
  help: "Help",
};

/**
 * Where an action works, in plain words (#6478, #9774). A row that works
 * everywhere says nothing: the hint is there for the actions that are
 * limited (#6905). Every list of shortcuts shows the same hint.
 */
export const SHORTCUT_SCOPE_HINTS: Readonly<Record<ShortcutScope, string | null>> = {
  global: null,
  terminal: "Terminal tabs",
  "editor-delegated": "Except in text fields and editors",
  "yields-to-terminal": "Not in a focused terminal",
  "remote-desktop": "Focused remote desktop",
  "file-browser": "Focused file browser",
  editor: "Focused file editor",
};

/**
 * The name of the last group of the shortcuts overlay and the cheat sheet:
 * the automations' hotkeys (#9776). They are not app actions, so the group is
 * not a {@link ShortcutCategory}; it always comes after the others.
 */
export const AUTOMATIONS_GROUP_LABEL = "Automations";
