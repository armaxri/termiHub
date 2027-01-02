import type { LucideIcon } from "lucide-react";
import type { CommandWayOn } from "@/services/contextCommands";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { FavoriteConnectionDetails, SavedConnection } from "@/types/connection";
import type { SettingsCategory } from "@/components/Settings/settingsRegistry";
import type { AgentRowActionKind } from "@/components/Sidebar/AgentNode/agentRowAction";
import { noResultsLabel } from "@/utils/searchHighlight";
import { ADD_TO_FAVORITES, REMOVE_FROM_FAVORITES } from "@/utils/connectionFavorites";

/**
 * DOM id of the results listbox the combobox input controls. Option ids are
 * derived from it by {@link useComboboxListNav} (`command-palette-list-opt-<index>`),
 * referenced by the input's `aria-activedescendant` so screen readers follow
 * arrow-key navigation while DOM focus stays in the input (WAI-ARIA combobox
 * pattern, #4330).
 */
export const LIST_ID = "command-palette-list";

/** A single fuzzy-matchable palette entry — either a command or a saved connection. */
export type PaletteEntry =
  | {
      kind: "command";
      /** Stable React/list key. */
      key: string;
      /** Primary text shown and matched against. */
      label: string;
      /** Effective accelerator string, or null. */
      accelerator: string | null;
      /**
       * Whether the command has an applicable target in the current context.
       * Context-bound commands (focus-panel, tab close/next/prev, terminal
       * find/clear) are disabled and non-activatable when false.
       */
      available: boolean;
      /** Why it is unavailable, said on its row (#6478). */
      unavailableReason?: string;
      /**
       * A known fix while it is unavailable (#10258): Enter or a click on the
       * blocked row runs it, and the row says "Enter: open settings".
       */
      wayOn?: CommandWayOn;
      /** What else finds it; never shown. */
      aliases: string[];
      /** Its glyph; the generic command glyph when it has none (#6158). */
      icon?: LucideIcon;
      /** What it does, on its row, when its name alone does not say (#8562). */
      description?: string;
      /**
       * It opens the browser (#9137): its row draws the shared external mark
       * after its name and says "(opens in browser)", as Buttons and menu rows
       * do for `opensExternal` (#9112).
       */
      opensExternal?: boolean;
      /** A service's action, making one or stopping all: listed under "Services" (#6676, #8419). */
      service?: boolean;
      /** A remote agent's action, or making one: listed under "Remote agents" (#8516). */
      agent?: boolean;
      /** Opens this sub-picker instead of running (#7099). */
      picker?: PaletteMode;
      /**
       * What Enter does, at the row's end, on a row named after what it acts
       * on: an agent's or a service's action leads with its name, as an
       * automation does, and says its verb here ("Shop · Start", #8737).
       */
      does?: string;
      /**
       * The agent or service it acts on (`agent:<id>`, `service:<id>`): the
       * empty list shows one row of each, the first that can run; a search
       * finds the others (#8737).
       */
      subject?: string;
      /**
       * Its verb phrase ("Stop service: Shop"), a secondary match key like a
       * workspace's, so typing the verb still finds a row that leads with the
       * name (#5530, #8737).
       */
      searchText?: string;
      /**
       * A service's row with other actions (#10108): Alt+Enter lists them, as
       * it opens another session of a connection, and its row says so.
       */
      moreActions?: boolean;
      /** Activate the entry. */
      run: () => void;
    }
  | {
      kind: "connection";
      key: string;
      label: string;
      /** Host used as a secondary match key, if any. */
      host: string;
      connection: SavedConnection;
      /**
       * Its open session tab, in the root list (#7930): Enter goes there and
       * Alt+Enter opens another session. Absent in the sub-pickers.
       */
      openTab?: OpenTabPlace | null;
    }
  | {
      /** An open tab of this window, in any panel or tab group (#7930). */
      kind: "tab";
      key: string;
      /** The title its tab shows. */
      label: string;
      /** Its connection's name, when the title is not it; never shown. */
      aliases: string[];
      place: OpenTabPlace;
    }
  | {
      /** A connection saved on a remote agent, in the "Toggle favorite…" picker (#7237). */
      kind: "agent-favorite";
      key: string;
      /** The connection's name. */
      label: string;
      /** The agent it is saved on: shown on the row and a match key. */
      agentName: string;
      agentId: string;
      definitionId: string;
      /** Its look: from the agent, or kept while the agent is offline. */
      details: FavoriteConnectionDetails;
      starred: boolean;
    }
  | {
      /** A remote agent, found like a saved connection (#8516). */
      kind: "agent";
      key: string;
      /** The agent's name, as its row shows it. */
      label: string;
      /** Its host, description and kind words; never shown. */
      aliases: string[];
      agentId: string;
      /** Its state, in its row's words ("Offline", "Connection failed"). */
      state: string;
      /** What Enter does: its row's hover action; `null` while it offers none. */
      action: AgentRowActionKind | null;
    }
  | {
      /** A connection saved on a remote agent, in the root list (#8516). */
      kind: "agent-connection";
      key: string;
      /** The connection's name. */
      label: string;
      /** The agent it is saved on: shown on the row ("On <agent>"). */
      agentName: string;
      agentId: string;
      definitionId: string;
      /** Its look: from the agent, or kept while the agent is offline. */
      details: FavoriteConnectionDetails;
      /** The agent's name and host; never shown. */
      aliases: string[];
      /**
       * Its open session tab, in the root list (#9224): Enter goes there and
       * Alt+Enter opens another session, as on a saved connection (#7930).
       */
      openTab?: OpenTabPlace | null;
    }
  | {
      kind: "automation";
      key: string;
      /** The automation's name — the primary text, never behind a prefix (#5519). */
      label: string;
      /** What else finds it: the verb, its former names, its tags. */
      aliases: string[];
      automationId: string;
      /** What Enter does with it. */
      automation: Automation;
      /** Its triggers are off. */
      triggersOff: boolean;
      /** Why it cannot run; it is inert then. */
      blocked: string | null;
      /** The same in a few words, on the row. */
      blockedShort: string | null;
      /** A step it runs past or may stop at, as a deleted automation (#6937). */
      notice: string | null;
    }
  | {
      kind: "broadcast";
      key: string;
      label: string;
      aliases: string[];
      /**
       * Whether the broadcast group has at least one connected terminal and
       * there is an automation to pick. Disabled and non-activatable when false.
       */
      available: boolean;
      /** Tooltip explaining why the entry is disabled. */
      unavailableReason: string;
    }
  | {
      kind: "broadcast-pick";
      key: string;
      label: string;
      /** The automation to run on the broadcast group's connected terminals. */
      automationId: string;
    }
  | {
      kind: "workspace";
      key: string;
      /** The workspace's name — the primary text, never behind a prefix (#5530). */
      label: string;
      /** Secondary match key ("Launch workspace: <name>") so the verb still finds it. */
      searchText: string;
      /** The saved workspace to launch, replacing the current layout. */
      workspaceId: string;
    }
  | {
      kind: "setting";
      key: string;
      /** The setting's label, as Settings shows it (#6675). */
      label: string;
      /** The Settings page it lives on: where Enter goes. */
      category: SettingsCategory;
      /** That page's name, on the row ("Terminal font size · Appearance"). */
      page: string;
      /** The field's `data-settings-anchor`: Enter lands on it (#8736). */
      anchor: string;
      /** Its description, keywords and page name; never shown. */
      aliases: string[];
    };

/** The palette's sub-picker, or `"root"` for the root command list. */
export type PaletteMode =
  | "root"
  | "broadcast"
  | "browse-files"
  | "favorite"
  | "tabs"
  | "new-service"
  | "service-actions"
  | "move-tab"
  | "move-all-tabs"
  | "move-tab-to-group"
  | "agent-from-ssh";

/**
 * A sub-picker's back button and what it lists, plural and lowercase, for
 * its search hint and no-results line ("No tabs match “x”.", #8578). A picker
 * the palette's own command opens has that command's search words too, which
 * Settings ▸ Keyboard finds it by as well (#9478).
 */
export const PICKERS: Record<
  Exclude<PaletteMode, "root">,
  { title: string; things: string; aliases?: readonly string[] }
> = {
  broadcast: {
    title: "Run automation on broadcast group",
    things: "automations",
  },
  "browse-files": {
    title: "Browse files on…",
    things: "connections",
    aliases: ["Files", "SFTP", "FTP", "Open files on a server", "Remote files"],
  },
  favorite: {
    title: "Toggle favorite…",
    things: "connections",
    aliases: ["Favourite", "Star", "Unstar", ADD_TO_FAVORITES, REMOVE_FROM_FAVORITES],
  },
  tabs: {
    title: "Go to tab…",
    things: "tabs",
  },
  "new-service": {
    title: "New service…",
    things: "kinds of service",
    aliases: ["Add service", "Tunnel", "File server", "Share a folder"],
  },
  // A service's other actions, from Alt+Enter on its row (#10108).
  "service-actions": {
    title: "Service actions",
    things: "actions",
  },
  "move-tab": {
    title: "Move tab to window…",
    things: "windows",
    // The tab menu's former name for it (#9476).
    aliases: ["Move to window", "Send tab to window", "Move tab to another window"],
  },
  "move-all-tabs": {
    title: "Move all tabs to window…",
    things: "windows",
    aliases: ["Merge windows", "Merge into window", "Move tabs to window", "Combine windows"],
  },
  "move-tab-to-group": {
    title: "Move tab to tab group…",
    things: "tab groups",
  },
  "agent-from-ssh": {
    title: "Use SSH connection as remote agent…",
    things: "SSH connections",
    aliases: ["Use as remote agent", "Set up agent on this host", "Agent from SSH connection"],
  },
};

/**
 * The palette's own picker commands, by action id (#9478): each is a key
 * binding with no default, and a bound key opens the palette on its picker.
 */
export const PICKER_COMMANDS = {
  "browse-files-on": "browse-files",
  "toggle-favorite": "favorite",
  "new-service": "new-service",
  "move-tab-to-window": "move-tab",
  "move-all-tabs-to-window": "move-all-tabs",
  "agent-from-ssh": "agent-from-ssh",
} as const satisfies Record<string, Exclude<PaletteMode, "root">>;

/** The action id of one of the palette's own picker commands. */
export type PickerCommandId = keyof typeof PICKER_COMMANDS;

/** A labelled part of the list; `label` is null for a ranked, unlabelled list. */
export interface PaletteSection {
  id: string;
  label: string | null;
  entries: PaletteEntry[];
}

/** Said when a command has no reason of its own. */
export const GENERIC_UNAVAILABLE = "Not available here";

/** Whether an entry is shown but inert in the current context. */
export function isDisabled(entry: PaletteEntry): boolean {
  if (entry.kind === "automation") return entry.blocked !== null;
  if (entry.kind === "agent") return entry.action === null;
  return (entry.kind === "command" || entry.kind === "broadcast") && !entry.available;
}

/**
 * The open tab an entry goes to (#9224): a tab row's own place, or the open
 * session of a saved connection or of a connection saved on an agent. `null`
 * for any other row, and for a connection with no open tab.
 */
export function openPlaceOf(entry: PaletteEntry): OpenTabPlace | null {
  if (entry.kind === "tab") return entry.place;
  if (entry.kind === "connection" || entry.kind === "agent-connection") {
    return entry.openTab ?? null;
  }
  return null;
}

/**
 * Whether Enter on an entry goes to the tab the user is on, so does nothing
 * (#7930): that tab's row, or its connection's row (#9224).
 */
export function isCurrentTab(entry: PaletteEntry): boolean {
  return openPlaceOf(entry)?.current === true;
}

/**
 * Where the highlight starts (#8733): on the top hit, unless Enter there would
 * do nothing (a row that cannot run, or the current tab) and a later hit does
 * something. The inert row stays listed, with its reason.
 */
export function startIndexOf(results: readonly PaletteEntry[]): number {
  const first = results.findIndex((entry) => !isDisabled(entry) && !isCurrentTab(entry));
  return first < 0 ? 0 : first;
}

/**
 * What Enter does on a row that cannot run (#10258): a blocked command's known
 * fix, or `undefined` on a row that can run or has none.
 */
export function wayOnOf(entry: PaletteEntry | undefined): CommandWayOn | undefined {
  return entry?.kind === "command" && !entry.available ? entry.wayOn : undefined;
}

/** Why an entry does nothing. */
export function disabledReason(entry: PaletteEntry): string | undefined {
  if (!isDisabled(entry)) return undefined;
  if (entry.kind === "broadcast") return entry.unavailableReason;
  if (entry.kind === "automation") return entry.blocked ?? undefined;
  if (entry.kind === "agent") return entry.state;
  if (entry.kind === "command") return entry.unavailableReason ?? GENERIC_UNAVAILABLE;
  return GENERIC_UNAVAILABLE;
}

/**
 * Whether Alt+Enter on `entry` opens it again beside what is open: another
 * session of a connection with an open tab (#7930), here or saved on an agent
 * (#9224), or a workspace in a new window, keeping the open tabs running
 * (#9152). On every other row Alt+Enter does nothing (#9224): it is never
 * Enter, so it never goes to the open tab it was pressed to leave alone.
 */
export function opensAnotherSession(
  entry: PaletteEntry | undefined
): entry is Extract<PaletteEntry, { kind: "connection" | "agent-connection" | "workspace" }> {
  if (entry?.kind === "connection" || entry?.kind === "agent-connection") return !!entry.openTab;
  return entry?.kind === "workspace";
}

/**
 * Whether Alt+Enter on `entry` lists its service's other actions (#10108),
 * its second action as a connection's is another session.
 */
export function opensMoreActions(
  entry: PaletteEntry | undefined
): entry is Extract<PaletteEntry, { kind: "command" }> {
  return entry?.kind === "command" && entry.moreActions === true && !!entry.subject;
}

/** Whether a row has a second action on Alt+Enter in `mode` (#7930, #9152, #10108). */
export function hasAltAction(entry: PaletteEntry | undefined, mode: PaletteMode): boolean {
  return opensAnotherSession(entry) || (mode === "root" && opensMoreActions(entry));
}

/**
 * The palette's no-results line, `No results match “x”.`: the empty state's
 * title, and what the count region says at zero (#9230).
 */
export function paletteNoMatchLabel(mode: PaletteMode, query: string): string {
  return noResultsLabel(mode === "root" ? "results" : PICKERS[mode].things, query);
}
