import { useCallback, useEffect, useMemo, useState } from "react";
import { matchSorter, defaultBaseSortFn, type RankedItem } from "match-sorter";
import {
  TerminalSquare,
  LayoutGrid,
  Radio,
  ChevronLeft,
  Search,
  Server,
  Plus,
  Settings,
  Zap,
  FolderOpen,
  Star,
  Pencil,
  type LucideIcon,
} from "lucide-react";
import { collectLiveTabs, getActiveTab, getComposedLayout, useAppStore } from "@/store/appStore";
import { openSessionIn, openTabPlacesIn, type OpenTabPlace } from "@/store/openTabPlaces";
import { showTerminal } from "@/utils/showTerminal";
import { formatComboForDisplay } from "@/services/keybindings";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import type { TabStatus } from "@/utils/tabStatus";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { OpenTabGlyph } from "./OpenTabGlyph";
import { useOpenTabStatus } from "./useOpenTabStatus";
import { useActivePanelId, useLayoutRenderTree } from "@/store/layoutSelectors";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { newServiceGroups } from "@/components/ServicesSidebar/newServiceEntries";
import { useServiceEntries } from "@/components/ServicesSidebar/useServiceEntries";
import type { ServiceModel } from "@/utils/serviceModel";
import { toast } from "@/components/ui";
import { tf } from "@/i18n/catalog";
import { buildCommands } from "@/services/commands";
import { useExperimentalFeatures, useLocalProcessSwitches } from "@/hooks/useExperimentalFeatures";
import {
  missingCalleeNotice,
  missingCalleeNoticeShort,
  runBlockedReason,
  runBlockedShort,
} from "@/utils/runBlocked";
import { openRunPicker } from "@/services/contextCommands";
import { useConnectSavedConnection } from "@/hooks/useConnectSavedConnection";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  browseFilesOf,
  fileCapableConnections,
  openTabOfConnection,
} from "@/utils/connectionFileActions";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { readConfigString } from "@/utils/connectionConfigFields";
import { hostQueryConfig, parseHostQuery } from "@/utils/quickConnect";
import { Modal, Input, EmptyState, Button } from "@/components/ui";
import type { Automation } from "@/types/generated/Automation";
import type { FavoriteConnectionDetails, SavedConnection } from "@/types/connection";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import "./CommandPalette.css";
import { useComboboxListNav } from "@/hooks/useComboboxListNav";
import { isImeComposing } from "@/utils/imeComposition";
import { paletteRecents, rememberPaletteEntry } from "./paletteRecents";
import {
  ADD_TO_FAVORITES,
  REMOVE_FROM_FAVORITES,
  agentFavoriteCandidates,
  favoriteDetailsIconConfig,
  favoriteToggleLabel,
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
} from "@/utils/connectionFavorites";
import { paletteSettings, rankPaletteSettings } from "./paletteSettings";
import { bulkEditLabel, useBulkEditRequest } from "@/components/Sidebar/bulkEditRequest";
import type { SettingsCategory } from "@/components/Settings/settingsRegistry";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
/**
 * DOM id of the results listbox the combobox input controls. Option ids are
 * derived from it by {@link useComboboxListNav} (`command-palette-list-opt-<index>`),
 * referenced by the input's `aria-activedescendant` so screen readers follow
 * arrow-key navigation while DOM focus stays in the input (WAI-ARIA combobox
 * pattern, #4330).
 */
const LIST_ID = "command-palette-list";

/** A single fuzzy-matchable palette entry — either a command or a saved connection. */
type PaletteEntry =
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
      /** What else finds it; never shown. */
      aliases: string[];
      /** Its glyph; the generic command glyph when it has none (#6158). */
      icon?: LucideIcon;
      /** Starts, stops or makes a service: listed under "Services" (#6676). */
      service?: boolean;
      /** Opens this sub-picker instead of running (#7099). */
      picker?: PaletteMode;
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
      /** Its description, keywords and page name; never shown. */
      aliases: string[];
    };

/** The palette's sub-picker, or `"root"` for the root command list. */
type PaletteMode = "root" | "broadcast" | "browse-files" | "favorite" | "tabs";

/** A sub-picker's back button, search hint and empty line. */
const PICKERS: Record<
  Exclude<PaletteMode, "root">,
  { title: string; placeholder: string; empty: string }
> = {
  broadcast: {
    title: "Run automation on broadcast group",
    placeholder: "Pick an automation to run on the broadcast group…",
    empty: "No matching automations.",
  },
  "browse-files": {
    title: "Browse files on…",
    placeholder: "Pick a connection to browse its files…",
    empty: "No matching connections.",
  },
  favorite: {
    title: "Toggle favorite…",
    placeholder: "Pick a connection to add to or remove from favorites…",
    empty: "No matching connections.",
  },
  tabs: {
    title: "Go to tab…",
    placeholder: "Type part of an open tab's name…",
    empty: "No matching tabs.",
  },
};

/** A labelled part of the list; `label` is null for a ranked, unlabelled list. */
interface PaletteSection {
  id: string;
  label: string | null;
  entries: PaletteEntry[];
}

/** Said when a command has no reason of its own. */
const GENERIC_UNAVAILABLE = "Not available here";

/** The entries that can run first, then the ones that cannot; otherwise in order. */
function availableFirst(entries: PaletteEntry[]): PaletteEntry[] {
  return [...entries.filter((e) => !isDisabled(e)), ...entries.filter((e) => isDisabled(e))];
}

/** The part of the empty list an entry belongs to, outside "Recent". */
function sectionOf(entry: PaletteEntry): string {
  if (entry.kind === "command") return entry.service ? "services" : "commands";
  if (entry.kind === "broadcast") return "commands";
  if (entry.kind === "automation") return "automations";
  if (entry.kind === "workspace") return "workspaces";
  // Never a part of the empty list: only a search finds them (#6675).
  if (entry.kind === "setting") return "settings";
  if (entry.kind === "tab") return "tabs";
  return "connections";
}

/**
 * The parts of the empty list, in the order people usually want them (#6676):
 * where to go first, then what to run, and the long command and service lists
 * last.
 */
const EMPTY_QUERY_SECTIONS = [
  // The sessions already open come right after Recent (#7930).
  { id: "tabs", label: "Open tabs" },
  { id: "connections", label: "Connections" },
  { id: "workspaces", label: "Workspaces" },
  { id: "automations", label: "Automations" },
  { id: "commands", label: "Commands" },
  { id: "services", label: "Services" },
] as const;

/**
 * The empty-query list in labelled parts (#6478): what was picked lately, then
 * the open tabs (#7930), connections, workspaces, automations, commands and services (#6676). In
 * each part the entries that can run come first. A recent entry is listed
 * once, under "Recent".
 */
function emptyQuerySections(entries: PaletteEntry[], recentKeys: readonly string[]) {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const recent = recentKeys.flatMap((key) => byKey.get(key) ?? []);
  const rest = entries.filter((entry) => !recentKeys.includes(entry.key));
  const sections: PaletteSection[] = [
    { id: "recent", label: "Recent", entries: recent },
    ...EMPTY_QUERY_SECTIONS.map(({ id, label }) => ({
      id,
      label,
      entries: availableFirst(rest.filter((e) => sectionOf(e) === id)),
    })),
  ];
  return sections.filter((section) => section.entries.length > 0);
}

/**
 * Among equally good matches, an entry that can run beats one that cannot
 * (#6676), so Enter on the top hit does something; an open tab beats the rest,
 * so Enter goes back to a session rather than opening another (#7930); then
 * match-sorter's own alphabetical tie-break.
 */
function availableFirstBaseSort(a: RankedItem<PaletteEntry>, b: RankedItem<PaletteEntry>) {
  return (
    Number(isDisabled(a.item)) - Number(isDisabled(b.item)) ||
    Number(b.item.kind === "tab") - Number(a.item.kind === "tab") ||
    defaultBaseSortFn(a, b)
  );
}

/** The key that opens another session of a connection with an open tab (#7930). */
const NEW_SESSION_KEY = formatComboForDisplay({ key: "Enter", alt: true });

/** Where an open tab is, on its row: "Lab · Right panel", "Current tab". */
function tabPlaceText({ where, current }: OpenTabPlace): string {
  return current ? (where ? `Current tab · ${where}` : "Current tab") : where;
}

/** What Enter does on a connection with an open tab: "Go to open tab · Lab". */
function openTabHint({ where, current }: OpenTabPlace): string {
  if (current) return "Open in the current tab";
  return where ? `Go to open tab · ${where}` : "Go to open tab";
}

/** Whether Alt+Enter on `entry` opens another session of it (#7930). */
function opensAnotherSession(
  entry: PaletteEntry | undefined
): entry is Extract<PaletteEntry, { kind: "connection" }> {
  return entry?.kind === "connection" && !!entry.openTab;
}

/** Whether a recent key points at something that was deleted (#6676). */
function isGoneTarget(key: string, liveKeys: ReadonlySet<string>): boolean {
  const stable = ["connection:", "workspace:", "automation:"].some((p) => key.startsWith(p));
  return stable && !liveKeys.has(key);
}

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
  "lock-passwords": ["Lock credential store", "Lock master password", "Lock now"],
  "toggle-macro-recording": ["Record macro"],
  "play-macro": ["Play macro", "Run macro", "Run workflow"],
};

/**
 * What else an automation is found by: the verb, and what it was called before
 * macros and workflows became automations (#5818, maintainer decision), so an old
 * habit still works. Never shown.
 */
function automationAliases({ name, tags }: Pick<Automation, "name" | "tags">): string[] {
  return [`Run automation: ${name}`, `Run macro: ${name}`, `Run workflow: ${name}`, ...tags];
}

/**
 * What Enter on an automation does, as the row's trailing hint: "Run in bash".
 * The name leads the row and the step count is the editor's business
 * (#5519, #6700).
 */
function automationDoes(automation: Automation, terminal: string): string {
  const { steps } = automation;
  const local = steps.length > 0 && steps.every((s) => s.kind === "run-local-process");
  return local ? "Run on this computer" : `Run in ${terminal}`;
}

/** Why an entry does nothing. */
function disabledReason(entry: PaletteEntry): string | undefined {
  if (!isDisabled(entry)) return undefined;
  if (entry.kind === "broadcast") return entry.unavailableReason;
  if (entry.kind === "automation") return entry.blocked ?? undefined;
  if (entry.kind === "command") return entry.unavailableReason ?? GENERIC_UNAVAILABLE;
  return GENERIC_UNAVAILABLE;
}

/**
 * The entry's secondary match keys: a connection's host, an automation's
 * aliases, or a workspace's "Launch workspace: <name>" phrase, so typing the
 * verb still finds an entry whose row shows only its name (#5519, #5530).
 */
function secondaryMatchKeys(entry: PaletteEntry): string | string[] {
  switch (entry.kind) {
    case "connection":
      return entry.host;
    case "agent-favorite":
      return entry.agentName;
    case "command":
    case "automation":
    case "broadcast":
    case "setting":
    case "tab":
      return entry.aliases;
    case "workspace":
      return entry.searchText;
    default:
      return "";
  }
}

/**
 * A search's results (#6675): commands, connections, workspaces, automations
 * and services ranked together, then the settings that match, in a part of
 * their own, so a setting never pushes what the user runs off the top.
 */
function searchSections(entries: PaletteEntry[], query: string): PaletteSection[] {
  const ranked = matchSorter(
    entries.filter((e) => e.kind !== "setting"),
    query,
    { keys: ["label", secondaryMatchKeys], baseSort: availableFirstBaseSort }
  );
  const settings = rankPaletteSettings(
    entries.filter((e): e is Extract<PaletteEntry, { kind: "setting" }> => e.kind === "setting"),
    query
  );
  const sections: PaletteSection[] = [
    { id: "results", label: null, entries: ranked },
    { id: "settings", label: "Settings", entries: settings },
  ];
  return sections.filter((section) => section.entries.length > 0);
}

/** Whether an entry is shown but inert in the current context. */
function isDisabled(entry: PaletteEntry): boolean {
  if (entry.kind === "automation") return entry.blocked !== null;
  return (entry.kind === "command" || entry.kind === "broadcast") && !entry.available;
}

/**
 * Command palette (Cmd/Ctrl+P): a keyboard-first modal that fuzzy-matches both
 * application commands and saved connections in one ranked list. Enter runs the
 * highlighted command or connects the highlighted connection; Arrow keys move
 * the selection and Esc closes (via the shared Modal).
 *
 * Composed from the shared {@link Modal} + {@link Input} primitives; matching is
 * delegated to `match-sorter`. Connecting reuses {@link useConnectSavedConnection}
 * so the palette shares the sidebar's exact credential flow.
 *
 * An automation's row starts with its name and ends with what Enter does and where ("Run in
 * prod-web", #6700); without a terminal the run picker asks where. While broadcasting, a "Run
 * automation on broadcast group" entry (#3430) opens a sub-picker; the chosen automation runs on
 * the group's connected terminals. Every run goes through `runAutomation`. Backspace on an empty
 * picker query returns to the root list.
 *
 * A search also finds settings, listed last (#6675); a search that finds
 * nothing offers to search Settings for it, on a button and on Enter. When
 * that search reads as a host (`db01.example.com`, `user@10.0.0.5:2222`), a
 * new SSH connection to it is offered first, and Enter takes it (#6685).
 */
/** Start a service from the palette. A failure is said, and stays on its row. */
function startService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const start = kind === "tunnel" ? store.startTunnel(id) : store.startEmbeddedServer(id);
  return start.catch(
    (err: unknown) => void toast.failure({ title: `Couldn't start ${name}`, reason: err })
  );
}

/** Stop a service from the palette, whose entry names what is open. */
function stopService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const stop = kind === "tunnel" ? store.stopTunnel(id) : store.stopEmbeddedServer(id);
  return stop.catch(
    (err: unknown) => void toast.failure({ title: `Couldn't stop ${name}`, reason: err })
  );
}

export function CommandPalette(): React.ReactElement {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const { connections } = useProjectedConnections();
  const automations = useAppStore((s) => s.automations);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const runAutomation = useAppStore((s) => s.runAutomation);
  const experimental = useExperimentalFeatures();
  // Connections saved on remote agents, for "Toggle favorite…" (#7237).
  const { remoteAgents, agentDefinitions } = useProjectedAgents();
  const agentCandidates = useMemo(
    () => (experimental ? agentFavoriteCandidates(remoteAgents, agentDefinitions) : []),
    [experimental, remoteAgents, agentDefinitions]
  );
  const localSwitches = useLocalProcessSwitches();
  // Where an automation would type: the active terminal tab's title.
  // "asks where" needs something to choose from.
  const anyTerminal = useAppStore((s) =>
    collectLiveTabs(s).some((tab) => tab.contentType === "terminal")
  );
  const recording = useAppStore((s) => s.recording !== null);
  const runTarget = useAppStore((s) => {
    const tab = getActiveTab(s);
    return tab?.contentType === "terminal" ? tab.title || "Terminal" : null;
  });
  const workspaces = useAppStore((s) => s.workspaces);
  const requestLaunchWorkspace = useAppStore((s) => s.requestLaunchWorkspace);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const getBroadcastTargetTabIds = useAppStore((s) => s.getBroadcastTargetTabIds);
  const { entries: serviceList } = useServiceEntries(false);
  const serviceModels = useMemo(() => serviceList.map((entry) => entry.model), [serviceList]);
  // Subscribed so the broadcast entry appears/disappears as broadcasting toggles.
  const broadcast = useProjectedBroadcast();
  // Context-bound command availability depends on live panel/terminal state;
  // subscribe so the entry list (and its disabled affordances) recompute when
  // the focused panel, its tabs, or the active panel change.
  const rootPanel = useLayoutRenderTree();
  const activePanelId = useActivePanelId();
  const { connect } = useConnectSavedConnection();
  // "Browse files on…" connects like the sidebar: plain FTP asks first (#7099).
  const { connect: guardedConnect, dialog: insecureFtpDialog } = useGuardedConnect();
  const fileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  const browsableConnections = useMemo(
    () => fileCapableConnections(connections, connectionTypes, fileBrowserEnabled),
    [connections, connectionTypes, fileBrowserEnabled]
  );

  // Every open tab and where it is (#7930); the composed layout is a stable
  // reference while the layout is unchanged.
  const layout = useAppStore((s) => getComposedLayout(s));
  const tabPlaces = useMemo(() => openTabPlacesIn(layout), [layout]);
  const tabStatusOf = useOpenTabStatus();
  const startPicker = useAppStore((s) => s.commandPalettePicker);

  const bulkSelection = useBulkEditRequest((s) => s.selection);
  const openBulkEdit = useBulkEditRequest((s) => s.open);

  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<PaletteMode>("root");
  // What was picked lately (#6478), kept in settings and shared by every window
  // (#6676); read each time the palette opens.
  const [recentKeys, setRecentKeys] = useState<readonly string[]>(paletteRecents);

  // All entries, by kind; the empty list regroups them (emptyQuerySections).
  // What it does now, not what it can do.
  const recordLabel = recording
    ? "Stop recording"
    : runTarget === null
      ? "Open a terminal and record"
      : `Start recording in ${runTarget}`;
  const entries = useMemo<PaletteEntry[]>(() => {
    // Open tabs (#7930), the one the user is on last: going there does nothing.
    const tabEntries: PaletteEntry[] = [
      ...tabPlaces.filter((p) => !p.current),
      ...tabPlaces.filter((p) => p.current),
    ].map((place) => {
      const connectionName = connections.find((c) => c.id === place.tab.connectionId)?.name;
      return {
        kind: "tab",
        key: `tab:${place.tab.id}`,
        label: place.title,
        aliases: connectionName && connectionName !== place.title ? [connectionName] : [],
        place,
      };
    });
    if (mode === "tabs") return tabEntries;
    if (mode === "broadcast") {
      return automations.map((a) => ({
        kind: "broadcast-pick",
        key: `broadcast-pick:${a.id}`,
        label: a.name,
        automationId: a.id,
      }));
    }
    if (mode === "favorite") {
      // Saved connections, then those saved on remote agents with the agent's
      // name (#7237); starred first, so the ones to remove are at hand (#7230).
      const picks: { starred: boolean; entry: PaletteEntry }[] = [
        ...connections.map((conn) => ({
          starred: conn.favorite === true,
          entry: {
            kind: "connection" as const,
            key: `favorite:${conn.id}`,
            label: conn.name,
            host: readConfigString(conn.config, "host") ?? "",
            connection: conn,
          },
        })),
        ...agentCandidates.map((candidate) => ({
          starred: candidate.starred,
          entry: {
            kind: "agent-favorite" as const,
            key: `favorite:${candidate.key}`,
            label: candidate.details.name,
            agentName: candidate.agent.name,
            agentId: candidate.agent.id,
            definitionId: candidate.definitionId,
            details: candidate.details,
            starred: candidate.starred,
          },
        })),
      ];
      return picks.sort((a, b) => Number(b.starred) - Number(a.starred)).map((pick) => pick.entry);
    }
    if (mode === "browse-files") {
      return browsableConnections.map((conn) => ({
        kind: "connection",
        key: `browse-files:${conn.id}`,
        label: conn.name,
        host: readConfigString(conn.config, "host") ?? "",
        connection: conn,
      }));
    }
    const commandEntries: PaletteEntry[] = buildCommands().map((cmd) => ({
      kind: "command",
      key: `command:${cmd.id}`,
      label: cmd.id === "toggle-macro-recording" ? recordLabel : cmd.label,
      accelerator: cmd.accelerator,
      available: cmd.available,
      unavailableReason: cmd.unavailableReason,
      aliases: [...(COMMAND_ALIASES[cmd.id] ?? []), ...(cmd.aliases ?? []), cmd.label],
      icon: cmd.icon,
      // From the palette, "Go to tab…" is its sub-picker (#7930).
      ...(cmd.id === "go-to-tab" ? { picker: "tabs" as const } : {}),
      run: cmd.run,
    }));
    // "Browse files on…" picks a saved connection that browses files (#7099).
    commandEntries.push({
      kind: "command",
      key: "command:browse-files-on",
      label: PICKERS["browse-files"].title,
      accelerator: null,
      available: browsableConnections.length > 0,
      unavailableReason: "No saved connection can browse files",
      aliases: ["Files", "SFTP", "FTP", "Open files on a server", "Remote files"],
      icon: FolderOpen,
      picker: "browse-files",
      run: () => {},
    });
    // "Toggle favorite…" stars or unstars a saved connection (#7230).
    commandEntries.push({
      kind: "command",
      key: "command:toggle-favorite",
      label: PICKERS.favorite.title,
      accelerator: null,
      available: connections.length > 0 || agentCandidates.length > 0,
      unavailableReason: "No saved connections",
      aliases: ["Favourite", "Star", "Unstar", ADD_TO_FAVORITES, REMOVE_FROM_FAVORITES],
      icon: Star,
      picker: "favorite",
      run: () => {},
    });
    // "Edit N connections…" for the tree's multi-selection (#7231).
    commandEntries.push({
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
    });
    const serviceEntries: PaletteEntry[] = [
      // Start and stop each service from here (#6028, slice 6).
      ...serviceModels.flatMap((model): PaletteEntry[] => {
        const can = (id: string) => model.actions.some((action) => action.id === id);
        const entry = (verb: "start" | "stop", label: string, run: () => void): PaletteEntry => ({
          kind: "command",
          key: `command:${verb}-service-${model.id}`,
          label,
          accelerator: null,
          available: true,
          aliases: [label, model.technical, model.what],
          icon: Server,
          service: true,
          run,
        });
        const open = model.counters?.active ?? 0;
        if (can("start") || can("retry")) {
          return [
            entry(
              "start",
              tf("service.palette.start", { name: model.name }),
              () => void startService(model)
            ),
          ];
        }
        if (can("stop") || can("stopWaiting")) {
          const label =
            open > 0
              ? tf("service.palette.stop.open", { name: model.name, count: String(open) })
              : tf("service.palette.stop", { name: model.name });
          return [entry("stop", label, () => void stopService(model))];
        }
        return [];
      }),
      ...newServiceGroups().flatMap((group) =>
        group.entries.map((entry): PaletteEntry => {
          const label = tf("service.palette.new", {
            what: entry.label,
            technical: entry.technical,
          });
          return {
            kind: "command",
            key: `command:new-service-${entry.id}`,
            label,
            accelerator: null,
            available: true,
            aliases: [label, entry.example ?? "", ...entry.words],
            service: true,
            run: entry.open,
          };
        })
      ),
    ];
    const connectionEntries: PaletteEntry[] = connections.map((conn) => ({
      kind: "connection",
      key: `connection:${conn.id}`,
      label: conn.name,
      host: readConfigString(conn.config, "host") ?? "",
      connection: conn,
      openTab: openSessionIn(tabPlaces, layout.activeTabGroupId, conn.id),
    }));
    const resolveAutomation = (id: string) => automations.find((x) => x.id === id);
    const automationEntries: PaletteEntry[] = automations.map((a) => {
      const notice = missingCalleeNotice(a, resolveAutomation);
      return {
        kind: "automation",
        key: `automation:${a.id}`,
        label: a.name,
        aliases: automationAliases(a),
        automationId: a.id,
        automation: a,
        triggersOff: a.triggers.length > 0 && a.triggersEnabled === false,
        blocked: runBlockedReason(a, resolveAutomation, localSwitches),
        blockedShort: runBlockedShort(a, resolveAutomation, localSwitches),
        notice: notice ? missingCalleeNoticeShort(notice) : null,
      };
    });
    // Only offered while broadcasting (#3430); disabled when the group has no
    // connected terminal or there is no automation to pick.
    const broadcastEntries: PaletteEntry[] = [];
    if (broadcast.active) {
      const connectedCount = getBroadcastTargetTabIds().length;
      const noun = connectedCount === 1 ? "terminal" : "terminals";
      broadcastEntries.push({
        kind: "broadcast",
        key: "broadcast",
        label: `Run automation on broadcast group (${connectedCount} ${noun})…`,
        aliases: ["Run macro on broadcast group", "Run workflow on broadcast group"],
        available: connectedCount > 0 && automations.length > 0,
        unavailableReason:
          connectedCount === 0
            ? "No connected terminals in the broadcast group"
            : "No automations to run",
      });
    }
    const workspaceEntries: PaletteEntry[] = workspaces.map((ws) => ({
      kind: "workspace",
      key: `workspace:${ws.id}`,
      label: ws.name,
      searchText: `Launch workspace: ${ws.name}`,
      workspaceId: ws.id,
    }));
    // Every setting, found by a search (#6675).
    const settingEntries: PaletteEntry[] = paletteSettings(experimental).map((setting) => ({
      kind: "setting",
      ...setting,
    }));
    return [
      ...commandEntries,
      ...serviceEntries,
      ...broadcastEntries,
      ...automationEntries,
      ...workspaceEntries,
      ...tabEntries,
      ...connectionEntries,
      ...settingEntries,
    ];
    // buildCommands() reads live panel/terminal state via the store to compute
    // each context command's availability; rootPanel and activePanelId are listed
    // so the entries (and their disabled affordances) recompute when focus moves,
    // even though they are not referenced directly in this closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    open,
    broadcast,
    getBroadcastTargetTabIds,
    connections,
    agentCandidates,
    automations,
    experimental,
    workspaces,
    browsableConnections,
    rootPanel,
    activePanelId,
    recordLabel,
    serviceModels,
    bulkSelection,
    openBulkEdit,
    tabPlaces,
    layout.activeTabGroupId,
  ]);

  // Ranked results. An empty root query lists every entry in labelled parts,
  // what was picked lately first (#6478); a sub-picker lists its own in order.
  const sections = useMemo<PaletteSection[]>(() => {
    if (query.trim() !== "") return searchSections(entries, query);
    if (mode !== "root") return [{ id: "results", label: null, entries }];
    return emptyQuerySections(entries, recentKeys);
  }, [entries, query, mode, recentKeys]);
  const results = useMemo(() => sections.flatMap((section) => section.entries), [sections]);

  // Reset the query (and, via the nav hook's reset key, the selection) each
  // time the palette opens.
  // "Go to tab…" opens it on the open tabs (#7930).
  useEffect(() => {
    if (open) {
      setQuery("");
      setMode(startPicker ?? "root");
      setRecentKeys(paletteRecents());
    }
  }, [open, startPicker]);

  const activate = useCallback(
    (entry: PaletteEntry | undefined, { newSession = false }: { newSession?: boolean } = {}) => {
      if (!entry) return;
      // A context-bound command with no applicable target is inert: leave the
      // palette open so the user sees it did nothing (and why, via the disabled
      // affordance) rather than silently dismissing.
      if (isDisabled(entry)) return;
      // A sub-picker's pick is not a root entry, so it is not remembered.
      // Nor is an open tab: its key ends with the tab.
      if (mode === "root" && entry.kind !== "tab") {
        const liveKeys = new Set(entries.map((e) => e.key));
        rememberPaletteEntry(entry.key, (key) => isGoneTarget(key, liveKeys));
      }
      // Entering a sub-picker keeps the palette open with a fresh query.
      if (entry.kind === "broadcast" || (entry.kind === "command" && entry.picker)) {
        setMode(entry.kind === "broadcast" ? "broadcast" : (entry.picker ?? "root"));
        setQuery("");
        return;
      }
      // Close first so the palette never stacks over a follow-on dialog (e.g.
      // the password prompt a connect may trigger).
      setOpen(false);
      if (entry.kind === "command") {
        entry.run();
      } else if (entry.kind === "tab") {
        // Its group, panel and tab come to the front, and a terminal takes focus.
        showTerminal(entry.place.tab.id);
      } else if (entry.kind === "automation") {
        // Without a terminal there is nothing to type into: ask where.
        if (runTarget === null) openRunPicker(entry.automationId);
        else void runAutomation(entry.automationId, { origin: "palette" });
      } else if (entry.kind === "broadcast-pick") {
        // Resolve the group at run time so it reflects the latest connections.
        void runAutomation(entry.automationId, {
          targetTabIds: getBroadcastTargetTabIds(),
          origin: "palette",
        });
      } else if (entry.kind === "workspace") {
        // The shared entry point confirms first when live sessions would end.
        requestLaunchWorkspace(entry.workspaceId);
      } else if (entry.kind === "setting") {
        openSettingsTab({ category: entry.category });
      } else if (entry.kind === "agent-favorite") {
        toggleAgentDefinitionFavorite(entry.agentId, entry.definitionId);
      } else if (mode === "favorite") {
        void toggleConnectionFavorite(entry.connection.id);
      } else if (mode === "browse-files") {
        const conn = entry.connection;
        browseFilesOf(openTabOfConnection(conn.id), (then) => void guardedConnect(conn, then));
      } else if (entry.openTab && !newSession) {
        // Already open: go there rather than opening a second session (#7930).
        showTerminal(entry.openTab.tab.id);
      } else {
        void connect(entry.connection);
      }
    },
    [
      connect,
      guardedConnect,
      mode,
      entries,
      runAutomation,
      runTarget,
      requestLaunchWorkspace,
      openSettingsTab,
      getBroadcastTargetTabIds,
      setOpen,
    ]
  );

  // Nothing matches: offer the Settings search for what was typed (#6675).
  const searchSettings = useCallback(() => {
    setOpen(false);
    openSettingsTab({ search: query.trim() });
  }, [openSettingsTab, query, setOpen]);
  const offerSettingsSearch = mode === "root" && query.trim() !== "";

  // Nothing matches and the search reads as a host: offer a new connection to
  // it, with the editor filled in (#6685).
  const hostQuery = useMemo(
    () => (offerSettingsSearch ? parseHostQuery(query) : null),
    [offerSettingsSearch, query]
  );
  const offerNewConnection = hostQuery !== null;
  const newConnection = useCallback(() => {
    if (!hostQuery) return;
    setOpen(false);
    openConnectionEditorTab("new", null, undefined, hostQueryConfig(hostQuery));
  }, [hostQuery, openConnectionEditorTab, setOpen]);

  // Backspace on an empty sub-picker query returns to the root list.
  const handleUnhandledKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Backspace" && mode !== "root" && query === "") {
        event.preventDefault();
        setMode("root");
      }
    },
    [mode, query]
  );

  const nav = useComboboxListNav({
    items: results,
    onSelect: activate,
    // Opening the palette, switching sub-picker and a new query each re-target
    // the top hit. `open` and `mode` never contain ":", so the key is unambiguous.
    resetKey: `${open}:${mode}:${query}`,
    listId: LIST_ID,
    homeEnd: true,
    onUnhandledKeyDown: handleUnhandledKeyDown,
  });

  // Enter with no match takes the one way on: search Settings (#6675).
  const { onKeyDown: navKeyDown } = nav.inputProps;
  const { activeItem } = nav;
  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // Alt+Enter on a connection that is open opens another session (#7930).
      if (
        event.key === "Enter" &&
        event.altKey &&
        !isImeComposing(event) &&
        opensAnotherSession(activeItem)
      ) {
        event.preventDefault();
        activate(activeItem, { newSession: true });
        return;
      }
      if (
        event.key === "Enter" &&
        !isImeComposing(event) &&
        results.length === 0 &&
        offerSettingsSearch
      ) {
        event.preventDefault();
        if (offerNewConnection) newConnection();
        else searchSettings();
        return;
      }
      navKeyDown(event);
    },
    [
      navKeyDown,
      activeItem,
      activate,
      results.length,
      offerSettingsSearch,
      searchSettings,
      offerNewConnection,
      newConnection,
    ]
  );

  // Arrowing onto an entry that does nothing says why (#6478).
  const activeEntry = nav.activeIndex >= 0 ? results[nav.activeIndex] : undefined;
  const activeReason = activeEntry ? disabledReason(activeEntry) : undefined;

  const renderOption = (entry: PaletteEntry, index: number) => {
    const disabled = isDisabled(entry);
    // The option's role and state are spelled out so the a11y lint sees them.
    const {
      role: _role,
      "aria-selected": selected,
      onClick: select,
      ...optionProps
    } = nav.getOptionProps(index);
    // An automation says it on its target line; the others on a line of their own.
    const reason = disabled && entry.kind !== "automation" ? disabledReason(entry) : undefined;
    const reasonId = reason ? `${optionProps.id}-reason` : undefined;
    // A connection that is open says what Alt+Enter does (#7930).
    const anotherSession = mode === "root" && opensAnotherSession(entry);
    const anotherId = anotherSession ? `${optionProps.id}-another` : undefined;
    // Alt+click is Alt+Enter's twin (#7930); the keys live on the input.
    const pointer = {
      onClick: (event: React.MouseEvent) => {
        if (anotherSession && event.altKey) activate(entry, { newSession: true });
        else select();
      },
    };
    return (
      <li
        key={entry.key}
        role="option"
        aria-selected={selected}
        {...optionProps}
        {...pointer}
        aria-disabled={disabled || undefined}
        aria-describedby={reasonId ?? anotherId}
        className={`command-palette__item${
          index === nav.activeIndex ? " command-palette__item--active" : ""
        }${disabled ? " command-palette__item--disabled" : ""}`}
        data-testid={`command-palette-item-${entry.key}`}
      >
        <span className="command-palette__icon" aria-hidden="true">
          {entry.kind === "command" ? (
            <CommandGlyph icon={entry.icon} />
          ) : entry.kind === "broadcast" ? (
            <Radio size={ICON_SIZE.md} />
          ) : entry.kind === "automation" || entry.kind === "broadcast-pick" ? (
            <Zap size={ICON_SIZE.md} />
          ) : entry.kind === "workspace" ? (
            <LayoutGrid size={ICON_SIZE.md} />
          ) : entry.kind === "setting" ? (
            <Settings size={ICON_SIZE.md} />
          ) : entry.kind === "tab" ? (
            <OpenTabGlyph tab={entry.place.tab} />
          ) : entry.kind === "agent-favorite" ? (
            <ConnectionIcon
              config={favoriteDetailsIconConfig(entry.details)}
              customIcon={entry.details.icon}
              iconColor={entry.details.iconColor}
              iconEmoji={entry.details.iconEmoji}
              size={ICON_SIZE.md}
            />
          ) : (
            <ConnectionIcon
              config={entry.connection.config}
              customIcon={entry.connection.icon}
              iconColor={entry.connection.iconColor}
              iconEmoji={entry.connection.iconEmoji}
              size={ICON_SIZE.md}
            />
          )}
        </span>
        <span className="command-palette__label">
          {entry.kind === "broadcast-pick" ? (
            <span className="command-palette__verb">Run </span>
          ) : null}
          <CutName text={entry.label} tooltip />
        </span>
        {reason ? (
          <span
            id={reasonId}
            className="command-palette__reason"
            data-testid={`command-palette-reason-${entry.key}`}
          >
            {reason}
          </span>
        ) : null}
        {entry.kind === "command" ? (
          entry.accelerator ? (
            <span className="command-palette__accelerator">{entry.accelerator}</span>
          ) : null
        ) : entry.kind === "automation" ? (
          <>
            <PaletteTarget
              text={`${
                entry.blocked !== null
                  ? `Cannot run: ${entry.blockedShort}`
                  : runTarget === null
                    ? anyTerminal
                      ? "Run: asks where"
                      : "open a terminal first"
                    : automationDoes(entry.automation, runTarget)
              }${entry.blocked === null && entry.notice ? ` · ${entry.notice}` : ""}${
                entry.triggersOff ? " · triggers off" : ""
              }`}
            />
            <span className="command-palette__type">Automation</span>
          </>
        ) : entry.kind === "broadcast" || entry.kind === "broadcast-pick" ? (
          <span className="command-palette__type">Broadcast</span>
        ) : entry.kind === "workspace" ? (
          <span className="command-palette__type">Workspace</span>
        ) : entry.kind === "setting" ? (
          <>
            <PaletteTarget text={entry.page} />
            <span className="command-palette__type">Setting</span>
          </>
        ) : entry.kind === "tab" ? (
          <OpenTabTrail
            place={entry.place}
            status={tabStatusOf(entry.place.tab)}
            text={tabPlaceText(entry.place)}
          />
        ) : entry.kind === "agent-favorite" ? (
          <PaletteTarget text={`${favoriteToggleLabel(entry.starred)} · On ${entry.agentName}`} />
        ) : mode === "favorite" ? (
          <PaletteTarget text={favoriteToggleLabel(entry.connection.favorite === true)} />
        ) : (
          <>
            {anotherSession && entry.openTab ? (
              <>
                <PaletteTarget text={openTabHint(entry.openTab)} />
                <span
                  id={anotherId}
                  className="command-palette__accelerator command-palette__another"
                  data-testid={`command-palette-another-${entry.key}`}
                >
                  {`${NEW_SESSION_KEY}: new session`}
                </span>
              </>
            ) : null}
            <span className="command-palette__type">
              {/* The type's own name ("SSH"), sentence case like the rest (#6183). */}
              {connectionTypes.find((ct) => ct.typeId === entry.connection.config.type)
                ?.displayName ?? entry.connection.config.type}
            </span>
          </>
        )}
      </li>
    );
  };

  return (
    <>
      {insecureFtpDialog}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Command palette"
        description="Fuzzy-find and run a command or connect to a saved connection"
        size="lg"
        hideClose
        data-testid="command-palette"
      >
        <div className="command-palette">
          {mode !== "root" && (
            <button
              type="button"
              className="command-palette__picker"
              onClick={() => {
                setMode("root");
                setQuery("");
              }}
              title="Back to commands (Backspace)"
              data-testid="command-palette-picker"
            >
              <ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />
              {PICKERS[mode].title}
            </button>
          )}
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "root"
                ? "Type a command, connection, tab or setting…"
                : PICKERS[mode].placeholder
            }
            aria-label="Command or connection search"
            {...nav.inputProps}
            onKeyDown={handleInputKeyDown}
            aria-expanded={results.length > 0}
            data-testid="command-palette-input"
          />
          {/* The count, for a screen reader (#6158). */}
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            data-testid="command-palette-count"
          >
            {results.length === 1 ? "1 result" : `${results.length} results`}
          </span>
          {/* Why the highlighted entry does nothing, for a screen reader (#6478). */}
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            data-testid="command-palette-unavailable"
          >
            {activeEntry && activeReason ? `${activeEntry.label}: ${activeReason}` : ""}
          </span>
          {results.length === 0 ? (
            <EmptyState
              title={mode === "root" ? `Nothing matches “${query.trim()}”.` : PICKERS[mode].empty}
              action={
                offerSettingsSearch ? (
                  <>
                    {offerNewConnection && (
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<Plus size={ICON_SIZE.sm} aria-hidden="true" />}
                        onClick={newConnection}
                        data-testid="command-palette-new-connection"
                      >
                        {`New connection to ${query.trim()}…`}
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Search size={ICON_SIZE.sm} aria-hidden="true" />}
                      onClick={searchSettings}
                      data-testid="command-palette-search-settings"
                    >
                      {`Search settings for “${query.trim()}”`}
                    </Button>
                  </>
                ) : undefined
              }
              data-testid="command-palette-empty"
            />
          ) : (
            <ul
              {...nav.listboxProps}
              className="command-palette__list"
              aria-label="Commands and connections"
            >
              {sections.map((section, sectionIndex) => {
                const offset = sections
                  .slice(0, sectionIndex)
                  .reduce((sum, previous) => sum + previous.entries.length, 0);
                const options = section.entries.map((entry, i) => renderOption(entry, offset + i));
                if (section.label === null) return options;
                const labelId = `${LIST_ID}-section-${section.id}`;
                return (
                  <li key={section.id} role="none" className="command-palette__section">
                    <div
                      id={labelId}
                      className="ui-section-label command-palette__section-label"
                      data-testid={`command-palette-section-${section.id}`}
                    >
                      {section.label}
                    </div>
                    <ul role="group" aria-labelledby={labelId} className="command-palette__group">
                      {options}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>
    </>
  );
}

/** An open tab row's end (#7930): where it is, its status mark, and "Tab". */
function OpenTabTrail({
  place,
  status,
  text,
}: {
  place: OpenTabPlace;
  status: TabStatus | undefined;
  text: string;
}) {
  return (
    <>
      {text ? <PaletteTarget text={text} /> : null}
      {status ? (
        <TabStatusMark
          status={status}
          label={STATUS_LABELS[status]}
          testId={`command-palette-tab-status-${place.tab.id}`}
          className="command-palette__tab-status"
        />
      ) : null}
      <span className="command-palette__type">Tab</span>
    </>
  );
}

/** A command row's glyph: its own, or the generic command glyph (#6158). */
function CommandGlyph({ icon: Icon }: { icon?: LucideIcon }) {
  return Icon ? <Icon size={ICON_SIZE.md} /> : <TerminalSquare size={ICON_SIZE.md} />;
}

/**
 * An automation row's target line (#6439): it ends with the name it acts on,
 * so it is cut in its middle and named in full on hover.
 */
function PaletteTarget({ text }: { text: string }) {
  return (
    <span className="command-palette__target">
      <CutName text={text} tooltip />
    </span>
  );
}
