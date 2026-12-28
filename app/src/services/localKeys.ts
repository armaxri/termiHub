import { isMac } from "@/utils/platform";
import { altKeyDisplayName } from "@/services/keybindings";

/**
 * The keys that work inside one focused widget — a tab, a Services row, a tree
 * row, the command palette — as opposed to the rebindable global bindings in
 * `keybindings.ts` (#6597).
 *
 * These keys are bound by the widget itself, so they never reach a focused
 * terminal and cannot be rebound. This one table feeds three places, which must
 * not drift apart:
 *
 * - the "In lists and tabs" group of the shortcuts overlay (F1);
 * - the matching tables in `docs/keyboard-shortcuts.md` (a test compares them);
 * - the `aria-keyshortcuts` the widgets announce (a test checks that every
 *   value the code declares has an entry here).
 *
 * Keys are written the way `aria-keyshortcuts` writes them (`Shift+F10`,
 * `Space`, `ArrowLeft`). `Mod` stands for Cmd on macOS and Ctrl elsewhere;
 * `ContextMenu` is the keyboard's Menu key.
 */

/** One thing a key does in a widget. */
export interface LocalKey {
  /** Stable id, unique within its context (test ids, React keys). */
  id: string;
  /** Alternative keys that do it, e.g. `["Delete", "Backspace"]`. */
  keys: string[];
  /**
   * The keys on macOS, when they differ by more than `Mod` (the toast hotkey,
   * #8590). Without it, macOS uses {@link keys}.
   */
  macKeys?: string[];
  /** What happens, in plain words. */
  action: string;
}

/** A widget that answers to its own keys while it has focus. */
export interface LocalKeyContext {
  id: LocalKeyContextId;
  /** Where the keys work, as the overlay shows it ("Focused tab"). */
  label: string;
  /** The `docs/keyboard-shortcuts.md` section that lists these keys. */
  docsSection: string;
  keys: LocalKey[];
}

export type LocalKeyContextId =
  | "activityBar"
  | "tab"
  | "tabGroupChip"
  | "serviceRow"
  | "treeRow"
  | "listRow"
  | "automationStep"
  | "palette"
  | "logViewer"
  | "fileList"
  | "transferList"
  | "terminalSearch"
  | "settings"
  | "sidebarSearch"
  | "workspaceGroupTab"
  | "notifications";

/** Shift+F10 or the Menu key: open the focused item's context menu. */
function menuKey(action: string): LocalKey {
  return { id: "menu", keys: ["Shift+F10", "ContextMenu"], action };
}

export const LOCAL_KEY_CONTEXTS: readonly LocalKeyContext[] = [
  {
    id: "activityBar",
    label: "Activity bar",
    docsSection: "Activity bar keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown"],
        action: "Move to the item above / below, in a bar at the side",
      },
      {
        id: "move-focus-horizontal",
        keys: ["ArrowLeft", "ArrowRight"],
        action: "Move to the item on the left / right, in a bar at the top",
      },
      { id: "first-last", keys: ["Home", "End"], action: "Move to the first / last item" },
      {
        id: "activate",
        keys: ["Enter", "Space"],
        action: "Show the item's view, or open the Settings menu",
      },
    ],
  },
  {
    id: "tab",
    label: "Focused tab",
    docsSection: "Session tab keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowLeft", "ArrowRight", "Home", "End"],
        action: "Move to another tab",
      },
      {
        id: "activate",
        keys: ["Enter", "Space"],
        action: "Show the tab; a terminal tab takes focus",
      },
      {
        id: "close",
        keys: ["Delete", "Backspace"],
        action: "Close the tab, after the same confirmation as its X",
      },
      { id: "rename", keys: ["F2"], action: "Rename the tab in place" },
      menuKey("Open the tab's context menu"),
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowLeft", "Mod+Shift+ArrowRight"],
        action: "Move the tab left / right",
      },
    ],
  },
  {
    id: "tabGroupChip",
    label: "Tab-group chip",
    docsSection: "Session tab keys",
    keys: [
      { id: "rename", keys: ["F2"], action: "Rename the tab group in place" },
      { id: "close", keys: ["Delete", "Backspace"], action: "Close the tab group" },
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowLeft", "Mod+Shift+ArrowRight"],
        action: "Move the tab group left / right",
      },
    ],
  },
  {
    id: "serviceRow",
    label: "Services row",
    docsSection: "Services list keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "Home", "End"],
        action: "Move to another row",
      },
      {
        id: "run",
        keys: ["Space"],
        action: "Start, stop, retry or restart the service — whatever its run button offers now",
      },
      { id: "edit", keys: ["Enter"], action: "Edit the service" },
      { id: "delete", keys: ["Delete"], action: "Delete the service" },
      // Each group's order and folders (#9278).
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowUp", "Mod+Shift+ArrowDown"],
        action: "Move the service, or a folder, up or down within its group",
      },
      {
        id: "expand",
        keys: ["ArrowLeft", "ArrowRight"],
        action: "Close or open a folder; from a service in a folder, go to the folder",
      },
    ],
  },
  {
    id: "listRow",
    label: "Saved-item row",
    docsSection: "Saved-item list keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "Home", "End"],
        action: "Move to another row",
      },
      {
        id: "activate",
        keys: ["Enter"],
        action: "Open the item's editor, or launch it where launching is its main action",
      },
      // One run key in every list (#9554), as Space on a connection or a service.
      {
        id: "run",
        keys: ["Space"],
        action:
          "Run or stop an automation, switch a schedule on or off, or pause, resume or stop a monitor",
      },
      {
        id: "run-alias",
        keys: ["Mod+Enter"],
        action: "Automations: run the automation, as Space does",
      },
      menuKey("Open the row's menu (the same menu as right-click and its … button)"),
      { id: "rename", keys: ["F2"], action: "Rename the item in place" },
      {
        id: "delete",
        keys: ["Delete", "Backspace"],
        action: "Delete the item, after the same confirmation (and Undo) as the menu's Delete…",
      },
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowUp", "Mod+Shift+ArrowDown"],
        action: "Move the item up / down, where the list keeps your order",
      },
    ],
  },
  {
    id: "automationStep",
    label: "Automation step handle",
    docsSection: "Automation step keys",
    keys: [
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowUp", "Mod+Shift+ArrowDown"],
        action: "Move the step up / down in its list",
      },
      {
        id: "move-out",
        keys: ["Mod+Shift+ArrowLeft"],
        action: "Move the step out of its condition or loop, to just after it",
      },
      {
        id: "move-into",
        keys: ["Mod+Shift+ArrowRight"],
        action: "Move the step into the end of the condition or loop right above it",
      },
      { id: "delete", keys: ["Delete"], action: "Delete the step (Undo brings it back)" },
    ],
  },
  {
    id: "treeRow",
    label: "Connection or agent row",
    docsSection: "Connection and agent tree keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "Home", "End"],
        action: "Move to another row",
      },
      {
        id: "expand",
        keys: ["ArrowLeft", "ArrowRight"],
        action: "Collapse / expand a folder, or move to its parent / first child",
      },
      { id: "activate", keys: ["Enter", "Space"], action: "Connect, or open / close the folder" },
      menuKey("Open the row's menu (the same menu as right-click and its … button)"),
      {
        id: "rename",
        keys: ["F2"],
        action: "Rename the connection, folder or agent in place",
      },
      {
        id: "delete",
        keys: ["Delete", "Backspace"],
        action: "Delete the row, after the same confirmation (and Undo) as the menu's Delete",
      },
      {
        id: "reorder",
        keys: ["Mod+Shift+ArrowUp", "Mod+Shift+ArrowDown"],
        action: "Move the connection, folder or agent up / down",
      },
      {
        id: "extend-selection",
        keys: ["Shift+ArrowUp", "Shift+ArrowDown"],
        action: "Connections: extend the selection to the row above / below",
      },
      {
        id: "toggle-selection",
        keys: ["Mod+Space"],
        action: "Connections: add the row to the selection, or take it out",
      },
      {
        id: "select-all",
        keys: ["Mod+A"],
        action: "Connections: select every connection the tree shows",
      },
      {
        id: "duplicate",
        keys: ["Mod+D"],
        action: "Connections: duplicate the row, or every selected row",
      },
      {
        id: "copy",
        keys: ["Mod+C"],
        action: "Connections: copy the row, or every selected row",
      },
      {
        id: "paste",
        keys: ["Mod+V"],
        action: "Paste copied connections into the folder, or into the row's folder",
      },
      { id: "clear-selection", keys: ["Escape"], action: "Clear the selection" },
    ],
  },
  {
    id: "palette",
    label: "Command palette",
    docsSection: "Command palette keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"],
        action: "Move to another result",
      },
      {
        id: "run",
        keys: ["Enter"],
        action:
          "Run or open the highlighted result; with no match, connect to a typed host or search Settings",
      },
      {
        id: "new-session",
        keys: ["Alt+Enter"],
        action:
          "On a connection that is already open, open another session (Enter goes to its tab)",
      },
      {
        id: "back",
        keys: ["Backspace"],
        action: "With an empty search in a sub-list, go back to the main list",
      },
      menuKey("On a Recent result, open its menu (Remove from history, Clear history…)"),
      {
        id: "remove-recent",
        keys: ["Delete"],
        action: "With an empty search, remove the highlighted Recent result (Undo brings it back)",
      },
      { id: "close", keys: ["Escape"], action: "Close the palette" },
    ],
  },
  {
    id: "fileList",
    label: "File browser list",
    docsSection: "File browser list keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"],
        action: "Move to another row (add Shift to extend the selection)",
      },
      { id: "toggle", keys: ["Space"], action: "Select or unselect the row" },
      { id: "select-all", keys: ["Mod+A"], action: "Select all rows" },
      { id: "open", keys: ["Enter"], action: "Open the folder, or open the file for editing" },
      { id: "rename", keys: ["F2"], action: "Rename the row" },
      { id: "up", keys: ["Backspace"], action: "Go up one folder" },
      { id: "copy", keys: ["Mod+C"], action: "Copy the selected rows" },
      { id: "cut", keys: ["Mod+X"], action: "Cut the selected rows" },
      { id: "paste", keys: ["Mod+V"], action: "Paste into the current folder" },
      {
        id: "delete",
        keys: ["Delete", "Mod+Backspace"],
        action:
          "Delete the selected rows like the menu's Delete: on this computer to the Trash, on a remote host after a confirmation",
      },
      {
        id: "delete-permanently",
        keys: ["Shift+Delete", "Mod+Alt+Backspace"],
        action: "Delete the selected rows permanently, skipping the Trash, after a confirmation",
      },
      menuKey("Open the row's actions menu (the right-click menu)"),
      {
        id: "type-ahead",
        keys: ["A–Z", "0–9"],
        action: "Type a name to jump to the next row that starts with it",
      },
      { id: "clear", keys: ["Escape"], action: "Clear the selection" },
    ],
  },
  {
    id: "transferList",
    label: "File transfer list",
    docsSection: "File transfer list keys",
    keys: [
      {
        id: "move-focus",
        keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"],
        action: "Move to another row (add Shift to extend the selection)",
      },
      { id: "toggle", keys: ["Space"], action: "Select or unselect the row" },
      { id: "select-all", keys: ["Mod+A"], action: "Select all rows" },
      { id: "open", keys: ["Enter"], action: "Open the folder, or the file in the editor" },
      { id: "up", keys: ["Backspace"], action: "Go up one folder" },
      { id: "copy", keys: ["F5"], action: "Copy the selection to the other pane" },
      {
        id: "switch-pane",
        keys: ["ArrowLeft", "ArrowRight"],
        action: "Move to the left / right pane's list; each pane keeps its cursor",
      },
      {
        id: "type-ahead",
        keys: ["A–Z", "0–9"],
        action: "Type a name to jump to the next row that starts with it",
      },
      { id: "rename", keys: ["F2"], action: "Rename the row" },
      {
        id: "delete",
        keys: ["Delete", "Mod+Backspace"],
        action:
          "Delete the selected rows like the menu's Delete: on this computer to the Trash, on a remote host after a confirmation",
      },
      {
        id: "delete-permanently",
        keys: ["Shift+Delete", "Mod+Alt+Backspace"],
        action: "Delete the selected rows permanently, skipping the Trash, after a confirmation",
      },
      menuKey("Open the row's actions menu (the right-click menu)"),
      { id: "clear", keys: ["Escape"], action: "Clear the selection" },
    ],
  },
  {
    id: "logViewer",
    label: "Log viewer search",
    docsSection: "Log Viewer search keys",
    // Bound by the Log Viewer itself, so a terminal keeps its own find key
    // (#8574), as in Settings.
    keys: [
      {
        id: "focus-search",
        keys: ["Mod+F"],
        action: "Anywhere in the Log Viewer: focus its search and select its text",
      },
      { id: "clear", keys: ["Escape"], action: "In the search field: clear the search" },
    ],
  },
  {
    id: "terminalSearch",
    label: "Terminal search field",
    docsSection: "Terminal search keys",
    keys: [
      { id: "next", keys: ["Enter"], action: "Go to the next match" },
      { id: "previous", keys: ["Shift+Enter"], action: "Go to the previous match" },
      {
        id: "toggle-case",
        keys: ["Alt+C"],
        macKeys: ["Mod+Alt+C"],
        action: "Toggle Match case",
      },
      {
        id: "toggle-whole-word",
        keys: ["Alt+W"],
        macKeys: ["Mod+Alt+W"],
        action: "Toggle Match whole word",
      },
      {
        id: "toggle-regex",
        keys: ["Alt+R"],
        macKeys: ["Mod+Alt+R"],
        action: "Toggle Use regular expression",
      },
      { id: "close", keys: ["Escape"], action: "Close the search bar" },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    docsSection: "Settings search keys",
    keys: [
      // Bound by the Settings panel itself, so a terminal keeps its own find
      // key (find-in-terminal is Cmd+F on macOS) (#7174).
      {
        id: "focus-search",
        keys: ["Mod+F"],
        action: "Focus the settings search and select its text",
      },
      { id: "clear", keys: ["Escape"], action: "In the search field: clear the search" },
    ],
  },
  {
    id: "sidebarSearch",
    label: "Sidebar search",
    docsSection: "Sidebar search keys",
    // One contract in the shared sidebar search, the same in every view
    // (#8576). Cmd/Ctrl+F is bound by the sidebar itself, so a terminal keeps
    // its own find key.
    keys: [
      {
        id: "focus-search",
        keys: ["Mod+F"],
        action: "Anywhere in the sidebar: focus its search and select its text",
      },
      {
        id: "open-top-hit",
        keys: ["Enter"],
        action: "In the search field: open the top hit, the same as Enter on its row",
      },
      {
        id: "to-results",
        keys: ["ArrowDown"],
        action: "In the search field: move to the first result",
      },
      {
        id: "clear",
        keys: ["Escape"],
        action: "In the search field: clear the search; on an empty field, leave it",
      },
    ],
  },
  {
    id: "workspaceGroupTab",
    label: "Workspace editor group tab",
    docsSection: "Workspace editor keys",
    keys: [
      {
        id: "rename",
        keys: ["F2"],
        action: "Rename the group (Enter does the same on the selected group)",
      },
      { id: "delete", keys: ["Delete"], action: "Remove the group, when there is more than one" },
    ],
  },
  {
    id: "notifications",
    label: "Notifications",
    docsSection: "Notification keys",
    // sonner's hotkey (`toastHotkey.ts`); a test keeps the two the same.
    keys: [
      {
        id: "focus",
        keys: ["Ctrl+Shift+F8"],
        macKeys: ["Mod+Alt+T"],
        action: "While a notification shows: move focus into the notifications",
      },
      {
        id: "leave",
        keys: ["Escape"],
        action: "In a notification: go back to where you were",
      },
    ],
  },
];

/** The context with this id. */
export function localKeyContext(id: LocalKeyContextId): LocalKeyContext {
  const context = LOCAL_KEY_CONTEXTS.find((c) => c.id === id);
  if (!context) throw new Error(`Unknown local key context: ${id}`);
  return context;
}

const KEY_NAMES: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Escape: "Esc",
  ContextMenu: "Menu key",
};

/** One part of a combo (`Mod`, `Shift`, `F10`) for display on `mac` or not. */
function keyPartName(part: string, mac: boolean): string {
  if (part === "Mod") return mac ? "Cmd" : "Ctrl";
  if (mac && part === "Alt") return altKeyDisplayName(true);
  return KEY_NAMES[part] ?? part;
}

/**
 * Where a modifier goes in a macOS key (#9144): Ctrl, Option, Shift, Cmd, the
 * menu bar's order, as `formatComboForDisplay` writes it.
 */
const MAC_MODIFIER_ORDER: Record<string, number> = {
  Ctrl: 0,
  Control: 0,
  Alt: 1,
  Shift: 2,
  Mod: 3,
  Meta: 3,
  Cmd: 3,
};

/** A combo's modifiers in the order the platform writes them: macOS reorders, others keep the table's. */
function orderedModifiers(mods: string, mac: boolean): string[] {
  const parts = mods ? mods.split("+") : [];
  if (!mac) return parts;
  return [...parts].sort((a, b) => (MAC_MODIFIER_ORDER[a] ?? 9) - (MAC_MODIFIER_ORDER[b] ?? 9));
}

/** Split a combo into its modifiers and its key: `Mod+Shift+ArrowLeft` → `Mod+Shift`, `ArrowLeft`. */
function splitCombo(combo: string): [string, string] {
  const at = combo.lastIndexOf("+");
  return at < 0 ? ["", combo] : [combo.slice(0, at), combo.slice(at + 1)];
}

/**
 * Alternative combos as display groups, naming the shared modifiers once:
 * `Mod+Shift+ArrowLeft`, `Mod+Shift+ArrowRight` → `Ctrl+Shift+← / →`.
 */
function keyGroups(keys: readonly string[], name: (part: string) => string, mac = false): string[] {
  const groups: string[] = [];
  let previousMods = "";
  for (const combo of keys) {
    const [mods, key] = splitCombo(combo);
    if (mods !== "" && mods === previousMods) {
      groups[groups.length - 1] += ` / ${name(key)}`;
    } else {
      groups.push([...orderedModifiers(mods, mac), key].map(name).join("+"));
    }
    previousMods = mods;
  }
  return groups;
}

/** The combos of `key` on macOS (`mac`) or elsewhere: its `macKeys` when it has them. */
export function localKeyKeys(key: LocalKey, mac: boolean = isMac()): string[] {
  return mac && key.macKeys ? key.macKeys : key.keys;
}

/**
 * A row's keys as the overlay shows them on the running platform, one entry
 * per key cap: `["←", "→", "Home", "End"]`, `["Shift+Cmd+← / →"]` on macOS.
 */
export function formatLocalKeys(keys: readonly string[], mac: boolean = isMac()): string[] {
  return keyGroups(keys, (part) => keyPartName(part, mac), mac);
}

/** A key part as `docs/keyboard-shortcuts.md` writes it, for every platform. */
function markdownPart(part: string): string {
  if (part === "Mod") return "<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>";
  if (part === "ContextMenu") return "the Menu key";
  return `<kbd>${keyPartName(part, false)}</kbd>`;
}

/**
 * The markdown rows (`| keys | action |`) for one context, as the docs list
 * them. A test keeps `docs/keyboard-shortcuts.md` containing each one.
 */
export function localKeysMarkdownRows(context: LocalKeyContext): string[] {
  return context.keys.map((key) => {
    const keys = keyGroups(key.keys, markdownPart).join(" / ");
    // Keys that differ on macOS by more than Mod name the macOS ones after.
    const mac = key.macKeys
      ? ` (macOS: ${keyGroups(key.macKeys, (part) => `<kbd>${keyPartName(part, true)}</kbd>`, true).join(" / ")})`
      : "";
    return `| ${keys}${mac} | ${key.action} |`;
  });
}

/**
 * Every key token any context lists, in `aria-keyshortcuts` syntax — what a
 * widget may declare. `Mod` combos list both their Ctrl and Meta forms.
 */
export function localKeyAriaTokens(context: LocalKeyContext): Set<string> {
  const tokens = new Set<string>();
  for (const key of context.keys) {
    for (const combo of [...key.keys, ...(key.macKeys ?? [])]) {
      if (combo.includes("Mod+")) {
        tokens.add(combo.replace("Mod+", "Control+"));
        tokens.add(combo.replace("Mod+", "Meta+"));
      } else {
        tokens.add(combo);
      }
    }
  }
  return tokens;
}

/**
 * The key a context-menu item shows for an action a focused widget also does
 * by key (#7173): the first key the table lists for `keyId` in `contextId`,
 * as the running platform types it — `F2`, `Delete`, `Enter`, `Shift+Cmd+←`.
 * Menus use this, not a hand-written string, so the hint and the widget's
 * keys stay one table. Throws on an unknown key, so a renamed entry fails its
 * test instead of silently dropping the hint.
 */
export function localKeyShortcut(
  contextId: LocalKeyContextId,
  keyId: string,
  index = 0,
  mac: boolean = isMac()
): string {
  const key = localKeyContext(contextId).keys.find((k) => k.id === keyId);
  const combo = key ? localKeyKeys(key, mac)[index] : undefined;
  if (!combo) throw new Error(`Unknown local key: ${contextId}.${keyId}[${index}]`);
  return formatLocalKeys([combo], mac)[0];
}
