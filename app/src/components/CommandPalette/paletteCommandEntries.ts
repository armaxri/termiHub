import { AppWindow, FolderOpen, Pencil, Plus, Star } from "lucide-react";
import { buildCommands } from "@/services/commands";
import { getActionAccelerator } from "@/services/keybindings";
import { bulkEditLabel } from "@/components/Sidebar/bulkEditRequest";
import { PICKERS, type PaletteEntry } from "./paletteEntry";

/** Words that find the Services view (#6028): what it was called, and its parts. */
const SERVICE_WORDS = [
  "Show services",
  "SSH tunnels",
  "Tunnels",
  "File servers",
  "Embedded servers",
  "Port forwarding",
  "Forward a port",
  "Proxy",
  "SOCKS",
  "Share a folder",
  "HTTP",
  "FTP",
  "TFTP",
];

const COMMAND_ALIASES: Record<string, string[]> = {
  "show-services": SERVICE_WORDS,
  "stop-all-services": ["Stop all tunnels", "Stop all file servers"],
  "quit-app": ["Exit termiHub", "Close all windows"],
  // Search words keep the store's old names (#8647): typing them still finds it.
  "lock-passwords": [
    "Lock passwords",
    "Lock credential store",
    "Lock vault",
    "Lock master password",
    "Lock now",
  ],
  "toggle-macro-recording": ["Record macro"],
  "play-macro": ["Play macro", "Run macro", "Run workflow"],
  // After Documentation's "Help": it is help on the keys (#8536).
  "show-shortcuts": ["Keys", "Hotkeys", "Key bindings", "Help"],
  "reset-terminal": ["Garbled terminal", "Stuck mouse mode", "Hidden cursor", "reset"],
};

/** What a command does, on its row, when its name alone does not say (#8562). */
const COMMAND_DESCRIPTIONS: Record<string, string> = {
  "reset-terminal": "Fix garbled text or a stuck mouse mode",
};

/** A command's description: what it acts on now (#10159), else what it does. */
function description(cmd: { id: string; description?: string }): string | undefined {
  return cmd.description ?? COMMAND_DESCRIPTIONS[cmd.id];
}

/** The app commands the palette lists under "Services", after each service's own (#8419). */
const SERVICE_COMMANDS: ReadonlySet<string> = new Set(["stop-all-services"]);

/** What the palette's own commands need to know of the app. */
export interface PaletteCommandContext {
  /**
   * What each toggle command does now, by action id (#8734), from
   * `useCommandStateLabels`; a command without one keeps its binding's label.
   */
  stateLabels: Readonly<Record<string, string>>;
  /** Some saved connection can browse files (#7099). */
  canBrowseFiles: boolean;
  /** Some connection, saved here or on an agent, can be starred (#7230). */
  canToggleFavorite: boolean;
  /** The active tab can move to another window (#9476). */
  canMoveTab: boolean;
  /** This window holds a tab to move to another window (#8698). */
  canMoveAllTabs: boolean;
  /** The connection tree's multi-selection (#7231). */
  bulkSelection: readonly string[];
  /** Opens the bulk editor on a selection. */
  openBulkEdit: (ids: readonly string[]) => void;
}

/** The app's commands, as palette entries. */
function appCommandEntries(stateLabels: Readonly<Record<string, string>>): PaletteEntry[] {
  return buildCommands().map((cmd) => ({
    kind: "command",
    key: `command:${cmd.id}`,
    label: stateLabels[cmd.id] ?? cmd.label,
    accelerator: cmd.accelerator,
    available: cmd.available,
    unavailableReason: cmd.unavailableReason,
    ...(cmd.wayOn ? { wayOn: cmd.wayOn } : {}),
    aliases: [...(COMMAND_ALIASES[cmd.id] ?? []), ...(cmd.aliases ?? []), cmd.label],
    icon: cmd.icon,
    ...(description(cmd) ? { description: description(cmd) } : {}),
    ...(cmd.opensExternal ? { opensExternal: true } : {}),
    // From the palette, "Go to tab…" is its sub-picker (#7930).
    ...(cmd.id === "go-to-tab" ? { picker: "tabs" as const } : {}),
    // …and "Move tab to tab group…" its group picker (#9418).
    ...(cmd.id === "move-tab-to-tab-group" ? { picker: "move-tab-to-group" as const } : {}),
    // Listed under "Services", after the commands that make one (#8419).
    ...(SERVICE_COMMANDS.has(cmd.id) ? { service: true } : {}),
    run: cmd.run,
  }));
}

/** The commands only the palette offers: five sub-pickers and the bulk editor. */
function paletteOnlyEntries(context: PaletteCommandContext): PaletteEntry[] {
  const { bulkSelection, openBulkEdit } = context;
  return [
    // "Browse files on…" picks a saved connection that browses files (#7099).
    {
      kind: "command",
      key: "command:browse-files-on",
      label: PICKERS["browse-files"].title,
      // A key the user bound to it (#9478).
      accelerator: getActionAccelerator("browse-files-on"),
      available: context.canBrowseFiles,
      unavailableReason: "No saved connection can browse files",
      aliases: [...(PICKERS["browse-files"].aliases ?? [])],
      icon: FolderOpen,
      picker: "browse-files",
      run: () => {},
    },
    // "Toggle favorite…" stars or unstars a saved connection (#7230).
    {
      kind: "command",
      key: "command:toggle-favorite",
      label: PICKERS.favorite.title,
      // A key the user bound to it (#9478).
      accelerator: getActionAccelerator("toggle-favorite"),
      available: context.canToggleFavorite,
      unavailableReason: "No saved connections",
      aliases: [...(PICKERS.favorite.aliases ?? [])],
      icon: Star,
      picker: "favorite",
      run: () => {},
    },
    // "New service…" picks a kind of service, as the Services view's New
    // buttons do (#8535): one row for "Get started" instead of each kind.
    {
      kind: "command",
      key: "command:new-service",
      label: PICKERS["new-service"].title,
      // A key the user bound to it (#9478).
      accelerator: getActionAccelerator("new-service"),
      available: true,
      aliases: [...(PICKERS["new-service"].aliases ?? [])],
      icon: Plus,
      service: true,
      picker: "new-service",
      run: () => {},
    },
    // "Move tab to window…" sends the active tab to a new or open window (#9476).
    {
      kind: "command",
      key: "command:move-tab-to-window",
      label: PICKERS["move-tab"].title,
      // A key the user bound to it (#9478).
      accelerator: getActionAccelerator("move-tab-to-window"),
      available: context.canMoveTab,
      unavailableReason: "This tab can't move to another window",
      aliases: [...(PICKERS["move-tab"].aliases ?? [])],
      icon: AppWindow,
      picker: "move-tab",
      run: () => {},
    },
    // "Move all tabs to window…" merges this window into another (#8698).
    {
      kind: "command",
      key: "command:move-all-tabs-to-window",
      label: PICKERS["move-all-tabs"].title,
      // A key the user bound to it (#9478).
      accelerator: getActionAccelerator("move-all-tabs-to-window"),
      available: context.canMoveAllTabs,
      unavailableReason: "This window has no tabs",
      aliases: [...(PICKERS["move-all-tabs"].aliases ?? [])],
      icon: AppWindow,
      picker: "move-all-tabs",
      run: () => {},
    },
    // "Edit N connections…" for the tree's multi-selection (#7231).
    {
      kind: "command",
      key: "command:bulk-edit-connections",
      label:
        bulkSelection.length > 1
          ? bulkEditLabel(bulkSelection.length)
          : "Edit selected connections…",
      accelerator: null,
      available: bulkSelection.length > 1,
      unavailableReason: "Select two or more connections in the tree",
      aliases: ["Bulk edit", "Edit several connections", "Username", "Jump host", "Icon color"],
      icon: Pencil,
      run: () => openBulkEdit(bulkSelection),
    },
  ];
}

/** Every command of the root list: the app's, then the palette's own. */
export function commandEntries(context: PaletteCommandContext): PaletteEntry[] {
  return [...appCommandEntries(context.stateLabels), ...paletteOnlyEntries(context)];
}
