import { matchSorterWithRankInfo, rankings } from "match-sorter";
import { compareNames } from "@/utils/locale";
import { rankedPaletteSettings, type RankedSetting } from "./paletteSettings";
import { isCurrentTab, isDisabled, type PaletteEntry, type PaletteSection } from "./paletteEntry";

/*
 * How the palette orders its list: the empty query's labelled parts and a
 * search's ranked results. Pure; the component only picks which to show.
 */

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
 * The first steps a new user takes (#8535), in the start screen's order, then
 * the other things one can make. "New remote agent" is there only while
 * experimental features are on, as its command is.
 */
const GET_STARTED_KEYS = [
  "command:new-connection",
  "command:new-terminal",
  "command:new-service",
  "command:import-from-tool",
  "command:restore-backup",
  "command:new-remote-agent",
] as const;

/**
 * The agent or service an entry acts on (#8737): an agent's own row, or an
 * action of an agent or a service. Empty for anything else.
 */
function subjectOf(entry: PaletteEntry): string {
  if (entry.kind === "agent") return entry.key;
  return entry.kind === "command" ? (entry.subject ?? "") : "";
}

/**
 * One row per agent or service (#8737): the first of each that can run, its
 * primary action (an agent's own row, a service's run control). The others,
 * New shell session or Edit, wait for a search, which finds them by the name.
 */
function firstOfEachSubject(entries: PaletteEntry[]): PaletteEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const subject = subjectOf(entry);
    if (subject === "") return true;
    if (seen.has(subject)) return false;
    seen.add(subject);
    return true;
  });
}

/** Whether anything is saved: a connection here or on a remote agent. */
function hasSavedConnections(entries: PaletteEntry[]): boolean {
  return entries.some((e) => e.kind === "connection" || e.kind === "agent-connection");
}

/**
 * The empty-query list in labelled parts (#6478): what was picked lately, then
 * the open tabs (#7930), connections, workspaces, automations, commands and
 * services (#6676). While no connection is saved, "Get started" leads with the
 * first steps (#8535). An entry is listed once, in the first part it fits,
 * and an agent or a service once, by its primary action (#8737).
 *
 * Only what can run is listed (#8535): a command that has nothing to act on
 * here ("Close tab" with no tab open) waits for a search, which still finds it
 * with its reason.
 */
export function emptyQuerySections(
  entries: PaletteEntry[],
  recentKeys: readonly string[]
): PaletteSection[] {
  const runnable = entries.filter((entry) => !isDisabled(entry));
  const byKey = new Map(runnable.map((entry) => [entry.key, entry]));
  const getStarted = hasSavedConnections(entries)
    ? []
    : GET_STARTED_KEYS.flatMap((key) => byKey.get(key) ?? []);
  const recent = recentKeys
    .flatMap((key) => byKey.get(key) ?? [])
    .filter((entry) => !getStarted.includes(entry));
  const listed = new Set([...getStarted, ...recent]);
  const rest = firstOfEachSubject(runnable.filter((entry) => !listed.has(entry)));
  const sections: PaletteSection[] = [
    { id: "get-started", label: "Get started", entries: getStarted },
    { id: "recent", label: "Recent", entries: recent },
    ...EMPTY_QUERY_SECTIONS.map(({ id, label }) => ({
      id,
      label,
      entries: rest.filter((e) => sectionOf(e) === id),
    })),
  ];
  return sections.filter((section) => section.entries.length > 0);
}

/** A search hit, with how well it matched (match-sorter's rank and key index). */
type RankedEntry = RankedSetting<PaletteEntry>;

/**
 * The better match first (#8536): the higher rank, so a contiguous or
 * word-start match of any kind beats a scattered-letter one; then a match on
 * the row's own text before one on a word it is only found by. Among equally
 * good matches an entry that can run beats one that cannot (#6676), so Enter
 * on the top hit does something; an open tab beats the rest, so Enter goes
 * back to a session rather than opening another (#7930), but the tab the user
 * is on comes after the other tabs, as in the unfiltered list (#8733); what
 * the user runs beats a setting (#6675); then alphabetical.
 */
function compareRanked(a: RankedEntry, b: RankedEntry): number {
  return (
    b.rank - a.rank ||
    a.keyIndex - b.keyIndex ||
    Number(isDisabled(a.item)) - Number(isDisabled(b.item)) ||
    Number(b.item.kind === "tab") - Number(a.item.kind === "tab") ||
    Number(isCurrentTab(a.item)) - Number(isCurrentTab(b.item)) ||
    Number(a.item.kind === "setting") - Number(b.item.kind === "setting") ||
    compareNames(a.item.label, b.item.label)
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
 * The words an entry is also found by, never shown on its row: a command's,
 * agent's, automation's or tab's aliases. Like a setting's, they match only
 * by containing the query (#8733), so "newer" does not find "Move to a new
 * computer" by its scattered letters; a contained alias keeps its rank.
 */
function aliasMatchKeys(entry: PaletteEntry): string[] {
  switch (entry.kind) {
    case "command":
    case "agent":
    case "agent-connection":
    case "automation":
    case "broadcast":
    case "setting":
    case "tab":
      return entry.aliases;
    default:
      return [];
  }
}

/**
 * The entry's other secondary match keys: a connection's host or a workspace's
 * "Launch workspace: <name>" phrase, or an agent's or service's action's
 * "Stop service: <name>", so typing the verb still finds an entry whose row
 * leads with its name (#5519, #5530, #8737).
 */
function secondaryMatchKeys(entry: PaletteEntry): string {
  switch (entry.kind) {
    case "connection":
      return entry.host;
    case "agent-favorite":
      return entry.agentName;
    case "workspace":
      return entry.searchText;
    case "command":
      return entry.searchText ?? "";
    default:
      return "";
  }
}

/**
 * A search's results (#6675, #8536): commands, connections, open tabs,
 * services, agents, workspaces, automations and settings in one list ranked by
 * how well each matched, so typing "theme" puts the Theme setting above a
 * command that only has the letters t-h-e-m-e somewhere in order. A setting
 * or an alias must contain the query; a row's own text may match scattered
 * letters, ranked last.
 */
export function searchSections(entries: PaletteEntry[], query: string): PaletteSection[] {
  const ranked: RankedEntry[] = matchSorterWithRankInfo(
    entries.filter((e) => e.kind !== "setting"),
    query,
    { keys: ["label", { key: aliasMatchKeys, threshold: rankings.CONTAINS }, secondaryMatchKeys] }
  ).map(({ item, rank, keyIndex }) => ({ item, rank, keyIndex }));
  const settings = rankedPaletteSettings(
    entries.filter((e): e is Extract<PaletteEntry, { kind: "setting" }> => e.kind === "setting"),
    query
  );
  const results = [...ranked, ...settings].sort(compareRanked).map(({ item }) => item);
  return results.length > 0 ? [{ id: "results", label: null, entries: results }] : [];
}
