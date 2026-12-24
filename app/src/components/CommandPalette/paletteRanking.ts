import { matchSorter, defaultBaseSortFn, type RankedItem } from "match-sorter";
import { rankPaletteSettings } from "./paletteSettings";
import { isDisabled, type PaletteEntry, type PaletteSection } from "./paletteEntry";

/*
 * How the palette orders its list: the empty query's labelled parts and a
 * search's ranked results. Pure; the component only picks which to show.
 */

/** The entries that can run first, then the ones that cannot; otherwise in order. */
function availableFirst(entries: PaletteEntry[]): PaletteEntry[] {
  return [...entries.filter((e) => !isDisabled(e)), ...entries.filter((e) => isDisabled(e))];
}

/** The part of the empty list an entry belongs to, outside "Recent". */
function sectionOf(entry: PaletteEntry): string {
  if (entry.kind === "command") {
    return entry.service ? "services" : entry.agent ? "agents" : "commands";
  }
  if (entry.kind === "agent") return "agents";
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
  { id: "agents", label: "Remote agents" },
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
export function emptyQuerySections(
  entries: PaletteEntry[],
  recentKeys: readonly string[]
): PaletteSection[] {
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

/** Whether a recent key points at something that was deleted (#6676). */
export function isGoneTarget(key: string, liveKeys: ReadonlySet<string>): boolean {
  const stable = ["connection:", "workspace:", "automation:", "agent:"].some((p) =>
    key.startsWith(p)
  );
  return stable && !liveKeys.has(key);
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
    case "agent":
    case "agent-connection":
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
export function searchSections(entries: PaletteEntry[], query: string): PaletteSection[] {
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
