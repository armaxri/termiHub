import { matchSorter, matchSorterWithRankInfo, rankings } from "match-sorter";
import { compareNames } from "@/utils/locale";
import { rankedPaletteSettings, type RankedSetting } from "./paletteSettings";
import {
  isCurrentTab,
  isDisabled,
  openPlaceOf,
  type PaletteEntry,
  type PaletteSection,
} from "./paletteEntry";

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
  // A host one has not saved, once (#10100).
  "command:quick-connect",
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

/**
 * One row per open session (#9224): a tab row is left out when a saved
 * connection's row in `entries` goes to that same tab, here or on an agent.
 * That row says "Go to open tab · where" and offers Alt+Enter for another
 * session; a tab with no saved connection keeps its own row, and "Go to
 * tab…" lists every tab.
 */
export function withoutTabsOfListedConnections(entries: PaletteEntry[]): PaletteEntry[] {
  const shownByConnection = new Set(
    entries.flatMap((entry) => {
      const place = entry.kind === "tab" ? null : openPlaceOf(entry);
      return place ? [`tab:${place.tab.id}`] : [];
    })
  );
  return entries.filter((entry) => entry.kind !== "tab" || !shownByConnection.has(entry.key));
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
  const runnable = withoutTabsOfListedConnections(entries.filter((entry) => !isDisabled(entry)));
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

/**
 * A search hit, with how well it matched (match-sorter's rank and key index),
 * and whether it stands for its agent or service on a search by kind (#9041).
 */
type RankedEntry = RankedSetting<PaletteEntry> & { byKind?: boolean };

/**
 * Whether a row's name is one the user gave (#9090): a connection, an
 * automation, a workspace, an agent, an open tab, or an agent's or a
 * service's action, which leads with its name. A command's or a setting's
 * name is the app's.
 */
function isUserNamed(entry: PaletteEntry): boolean {
  if (entry.kind === "command") return subjectOf(entry) !== "";
  return entry.kind !== "setting" && entry.kind !== "broadcast";
}

/**
 * How much a hit is on the words the user reads on the row (#9090): its own
 * text at a word's start or better, a name the user gave above the app's
 * names ("Release" above "Reset interface size" for "re"); 0 for a hit
 * anywhere else.
 */
function labelWordTier({ item, rank, keyIndex }: RankedEntry): number {
  if (keyIndex !== 0 || rank < rankings.WORD_STARTS_WITH) return 0;
  return isUserNamed(item) ? 2 : 1;
}

/**
 * The better match first (#8536): the higher rank, so a contiguous or
 * word-start match of any kind beats a scattered-letter one; then a match on
 * the row's own text before one on a word it is only found by. The user's
 * words beat the app's words (#9090): a row whose name starts a word with the
 * query comes first, a name the user gave before the app's own, even one that
 * cannot run (the highlight still starts on one that can, #8733); then an agent or a service found by a whole word of what
 * it is ("tunnel"), as the thing the user searched for (#9041); then by which
 * key matched. Among equally good matches an entry that can run beats one that
 * cannot (#6676), so Enter on the top hit does something; a row that goes to
 * an open tab (a tab, or a connection with one, #9224) beats the rest, so
 * Enter goes back to a session rather than opening another (#7930), but the
 * tab the user is on comes after the other tabs, as in the unfiltered list
 * (#8733); what the user runs beats a setting (#6675); then
 * alphabetical.
 */
function compareRanked(a: RankedEntry, b: RankedEntry): number {
  return (
    b.rank - a.rank ||
    labelWordTier(b) - labelWordTier(a) ||
    Number(!!b.byKind) - Number(!!a.byKind) ||
    a.keyIndex - b.keyIndex ||
    Number(isDisabled(a.item)) - Number(isDisabled(b.item)) ||
    Number(openPlaceOf(b.item) !== null) - Number(openPlaceOf(a.item) !== null) ||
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
 * Whether a hit is an agent's or a service's row found only by a word it is
 * also found by, its kind ("tunnel", "file server") or a port, not by its
 * name or an action's verb (#9041). `oneRowPerSubjectFoundByKind` keeps one
 * such row per agent or service.
 */
function isFoundByWord({ item, keyIndex }: RankedEntry): boolean {
  if (subjectOf(item) === "") return false;
  return keyIndex >= 1 && keyIndex <= aliasMatchKeys(item).length;
}

/** The words of `text`, lowercased: letters and digits only. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Whether the query is one or more whole words of one of the entry's aliases
 * (#9090): "agent" or "remote agent" of "remote agent server", never its
 * prefix "re". Only then does a row found by what it is stand for its kind.
 */
function matchesWholeAliasWords(entry: PaletteEntry, query: string): boolean {
  const wanted = wordsOf(query);
  if (wanted.length === 0) return false;
  return aliasMatchKeys(entry).some((alias) => {
    const words = wordsOf(alias);
    return words.some((_, start) => wanted.every((word, i) => words[start + i] === word));
  });
}

/**
 * One row per agent or service a search finds only by what it is (#9041), as
 * the empty list shows them (#8737): its first action that can run. Typing
 * "tunnel" lists every tunnel once rather than each tunnel's three actions;
 * typing its name or a verb ("stop") still lists each action that matches.
 */
function oneRowPerSubjectFoundByKind(
  entries: PaletteEntry[],
  query: string,
  ranked: RankedEntry[]
): RankedEntry[] {
  // A row whose name or verb phrase contains the query is listed as it is.
  const byNameOrVerb = new Set(
    matchSorter(
      entries.filter((e) => subjectOf(e) !== ""),
      query,
      { keys: ["label", secondaryMatchKeys], threshold: rankings.CONTAINS }
    )
  );
  // Each agent's or service's primary row: the first that can run, else the first.
  const primary = new Map<string, PaletteEntry>();
  for (const entry of firstOfEachSubject(entries.filter((e) => !isDisabled(e)))) {
    if (subjectOf(entry) !== "") primary.set(subjectOf(entry), entry);
  }
  for (const entry of firstOfEachSubject(entries)) {
    const subject = subjectOf(entry);
    if (subject !== "" && !primary.has(subject)) primary.set(subject, entry);
  }
  return ranked.flatMap((hit) => {
    if (byNameOrVerb.has(hit.item) || !isFoundByWord(hit)) return [hit];
    if (primary.get(subjectOf(hit.item)) !== hit.item) return [];
    // A prefix of a kind word ("re" of "remote agent") is a plain alias hit (#9090).
    return [matchesWholeAliasWords(hit.item, query) ? { ...hit, byKind: true } : hit];
  });
}

/**
 * One row per service on a search too (#10108), as a connection has one: its
 * best hit, so its name lists its lead step and a verb ("edit shop") that
 * action. Its other actions are on Alt+Enter. An agent keeps its rows.
 */
function oneRowPerService(results: PaletteEntry[]): PaletteEntry[] {
  const seen = new Set<string>();
  return results.filter((entry) => {
    const subject = subjectOf(entry);
    if (!subject.startsWith("service:")) return true;
    if (seen.has(subject)) return false;
    seen.add(subject);
    return true;
  });
}

/**
 * Scattered-letter hits of entries that cannot run are left out (#9090) while
 * anything matches contiguously or at a word's start: "night" lists the
 * Nightly automations, not "Focus panel right" by n-i-g-h-t. A contiguous
 * query ("panel right") still finds them, with their reason.
 */
function withoutScatteredInert(hits: RankedEntry[]): RankedEntry[] {
  // match-sorter ranks a scattered hit between MATCHES and ACRONYM, by how close its letters are.
  const scattered = (hit: RankedEntry) => hit.rank < rankings.ACRONYM;
  if (hits.every(scattered)) return hits;
  return hits.filter((hit) => !scattered(hit) || !isDisabled(hit.item));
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
  const ranked: RankedEntry[] = oneRowPerSubjectFoundByKind(
    entries,
    query,
    matchSorterWithRankInfo(
      entries.filter((e) => e.kind !== "setting"),
      query,
      {
        keys: ["label", { key: aliasMatchKeys, threshold: rankings.CONTAINS }, secondaryMatchKeys],
      }
    ).map(({ item, rank, keyIndex }) => ({ item, rank, keyIndex }))
  );
  const settings = rankedPaletteSettings(
    entries.filter((e): e is Extract<PaletteEntry, { kind: "setting" }> => e.kind === "setting"),
    query
  );
  const results = oneRowPerService(
    withoutTabsOfListedConnections(
      withoutScatteredInert([...ranked, ...settings])
        .sort(compareRanked)
        .map(({ item }) => item)
    )
  );
  return results.length > 0 ? [{ id: "results", label: null, entries: results }] : [];
}
