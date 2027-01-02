/**
 * Middle truncation for tab titles (#5827). A tab strip that ellipsizes the
 * *end* of a title cuts exactly the part that tells two tabs apart: the
 * duplicate counter `name (2)` (#5667) and the unique tail of an id-like name
 * (`sys-pr-telnet-0d8db725`). The title is split into a `head` that may be
 * ellipsized and a `tail` that always stays visible, so a narrow tab reads
 * `sys-pr-tel…0d8db725 (2)` instead of `sys-pr-telnet-0d…`.
 */

import type { ConnectionConfig } from "@/types/terminal";
import { readConfigString } from "@/utils/connectionConfigFields";
import { AGENT_TAB_SEPARATOR } from "@/utils/defaultTabTitle";
import { splitHostForTruncation } from "@/utils/hostTruncation";
import { splitNetworkToolTitle } from "@/utils/networkToolTabTitle";
import { splitForMiddleTruncation } from "@/utils/middleTruncation";

/** How many characters of the base name stay visible at the end of a narrow tab. */
export const TAB_TITLE_TAIL_CHARS = 8;

/**
 * The most a prose title's whole-word tail may take (#6388): less than other
 * labels' budget, so the tail still fits a tab at its 120px minimum.
 */
export const TAB_TITLE_WORDS_CHARS = 12;

/**
 * The longest shell suffix (` · bash`, ` · WSL: Ubuntu`) an agent tab keeps
 * whole. A longer text after the separator is not a shell name, so the title
 * is split like any other.
 */
export const AGENT_SHELL_SUFFIX_MAX_CHARS = 16;

/** How an agent setup tab's title starts (`Setup: <agent>`). */
const SETUP_TAB_PREFIX = "Setup: ";

/**
 * A connection tab's `user@host[:port]` title (#6421): its host is cut at a
 * label boundary, keeping the whole domain, like the status bar's chips.
 */
const USER_AT_HOST = /^[^\s@]+@[^\s@]+$/u;

/** A duplicate counter suffix such as ` (2)` (see `getTabDisplayTitle`). */
const COUNTER_SUFFIX = /\s\(\d+\)$/u;

/** A tab title's name and its duplicate counter (` (2)`), split apart (#6736). */
export interface TabTitleCounter {
  /** The title without its counter: what the tab middle-truncates. */
  name: string;
  /** The duplicate counter with its leading space, or `""` when there is none. */
  counter: string;
}

/**
 * Split the duplicate counter off `title` (#6736). The tab shows the counter
 * in a slot of its own, outside the box the name is cut to fit, so a
 * duplicate's name keeps the same head as its twin's: `sys-pr-tab-l…a4ed0cbd`
 * beside `sys-pr-tab-l…a4ed0cbd (2)`, not `sys-pr-ta…a4ed0cbd (2)`.
 */
export function splitTabCounter(title: string): TabTitleCounter {
  const counter = COUNTER_SUFFIX.exec(title)?.[0] ?? "";
  // A title that is only a counter has no name to cut: it stays whole.
  if (!counter || counter.length === title.length) return { name: title, counter: "" };
  return { name: title.slice(0, -counter.length), counter };
}

export interface TabTitleParts {
  /** The leading part, ellipsized when the tab is too narrow. */
  head: string;
  /** The trailing part that is never truncated; empty for a short title. */
  tail: string;
  /**
   * The head carries nothing the other tabs do not share (#6410): it is shown
   * as a bare "…" before the tail (`…central 8`), not ellipsized from its end.
   */
  elided?: boolean;
  /**
   * Whole leading words every other tab shares exactly (#8470), such as the
   * `Edit: ` of connection editor tabs. Shown as a bare "…" before the head,
   * which then starts with what tells the tabs apart: `…Throwaway Ub…Ubuntu`,
   * never `…Ubuntu`. Not part of `head`: `dropped + head + tail` is the title.
   */
  dropped?: string;
}

/**
 * An agent shell tab's `<agent> · <shell>` title split before the separator
 * (#5956), or `null` for any other title. The agent name is the head and
 * ellipsizes from its end only when the tab really is too narrow; the shell
 * suffix stays whole. Cutting the middle of the agent name instead saved a
 * single character at the cost of the id users match against the sidebar
 * (`sys-pr-agent-8829f1…f · bash`).
 */
function splitAgentShellTitle(base: string): { name: string; shell: string } | null {
  const at = base.lastIndexOf(AGENT_TAB_SEPARATOR);
  if (at <= 0) return null;
  const shell = base.slice(at);
  const shellName = shell.slice(AGENT_TAB_SEPARATOR.length);
  if (!shellName.trim() || Array.from(shellName).length > AGENT_SHELL_SUFFIX_MAX_CHARS) {
    return null;
  }
  return { name: base.slice(0, at), shell };
}

/**
 * Split `title` into a truncatable head and an always-visible tail. The tail is
 * the end of the base name plus any duplicate counter: whole words of a prose
 * title (at most {@link TAB_TITLE_WORDS_CHARS} characters, never starting with a
 * space, #6388) or the last {@link TAB_TITLE_TAIL_CHARS} characters of an
 * id-like one; an agent tab's tail is its ` · <shell>` suffix instead.
 * A base name too short to be worth splitting keeps the
 * whole name in the head, but its counter still goes to the tail. Splits on
 * code points, so an emoji or surrogate pair is never cut in half.
 */
export function splitTabTitle(title: string): TabTitleParts {
  const counter = COUNTER_SUFFIX.exec(title)?.[0] ?? "";
  const base = counter ? title.slice(0, -counter.length) : title;
  const agent = splitAgentShellTitle(base);
  if (agent) return { head: agent.name, tail: agent.shell + counter };
  // A setup tab follows the agent tab's rule (#5980): the name is cut from its end.
  if (base.startsWith(SETUP_TAB_PREFIX)) return { head: base, tail: counter };
  // A `user@host` title is cut the way the status bar cuts hosts (#6421).
  const host = USER_AT_HOST.test(base) ? splitHostForTruncation(base) : null;
  if (host) return { head: host.head, tail: host.tail + counter };
  // A network tool tab named after its target cuts that host the same way (#6832).
  const tool = splitNetworkToolTitle(base);
  const toolHost = tool ? splitHostForTruncation(tool.target) : null;
  if (tool && toolHost) {
    return { head: tool.prefix + toolHost.head, tail: toolHost.tail + tool.detail + counter };
  }
  // Only a base that leaves a meaningful head before the tail is split.
  const parts = splitForMiddleTruncation(base, TAB_TITLE_TAIL_CHARS, TAB_TITLE_WORDS_CHARS);
  return { head: parts.head, tail: parts.tail + counter };
}

/**
 * How many characters of a prose title's first word a narrow tab keeps at
 * least (#6403): `Production…4`, never just the end of the title.
 */
export const TAB_TITLE_LEAD_CHARS = 10;

/** How many whole tabs a full strip should still show at least (#6403 review). */
export const TAB_STRIP_MIN_TABS = 3;

/** How many characters of the first word a tab keeps when room is short. */
export const TAB_TITLE_SHORT_LEAD_CHARS = 8;

/**
 * How many leading characters a full strip's tab keeps at least (and an
 * id-like title always): `Prod…central 4`.
 */
export const TAB_TITLE_ID_LEAD_CHARS = 4;

const ELLIPSIS = "\u2026";
const SPACE = /\s/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;

/** A title cut at `at` code units: `head + tail` is always the title. */
function cutAt(title: string, at: number): TabTitleParts {
  return { head: title.slice(0, at), tail: title.slice(at) };
}

/**
 * The ways a tab may split `title`, the preferred first (#6403): the split of
 * {@link splitTabTitle}, then shorter tails, then no tail at all. A prose tail
 * gives way a whole word at a time (`eu-central 4` → `4`); an agent tab's
 * ` · <shell>` suffix is kept whole or dropped, keeping only the counter. The
 * unique end of an id-like title (no spaces) is never dropped.
 */
export function tabTitleTailOptions(title: string): TabTitleParts[] {
  const split = splitTabTitle(title);
  if (!split.tail) return [split];
  const counter = COUNTER_SUFFIX.exec(title)?.[0] ?? "";
  const base = counter ? title.slice(0, -counter.length) : title;
  if (!SPACE.test(base)) return [split];
  const options = [split];
  const add = (at: number) => {
    if (at > title.length - split.tail.length && at < title.length) options.push(cutAt(title, at));
  };
  if (splitAgentShellTitle(base) || base.startsWith(SETUP_TAB_PREFIX)) {
    if (counter) add(title.length - counter.length);
  } else {
    // Every later word start inside the tail, and every part of a
    // hyphenated word (`eu-central 4` → `central 4`, #6403 review).
    for (let i = title.length - split.tail.length + 1; i < title.length; i++) {
      const wordStart = !SPACE.test(title[i]) && SPACE.test(title[i - 1]);
      const afterHyphen = title[i - 1] === "-" && WORD_CHAR.test(title[i]);
      if (wordStart || afterHyphen) add(i);
    }
  }
  options.push({ head: title, tail: "" });
  return options;
}

/**
 * The leading characters a tab tries to keep, the most first (#6403 review):
 * the first word (up to {@link TAB_TITLE_LEAD_CHARS}), then fewer, down to
 * {@link TAB_TITLE_ID_LEAD_CHARS}, before the distinguishing tail gives way.
 */
function tabTitleLeads(title: string): string[] {
  const chars = Array.from(title);
  const space = chars.findIndex((c) => SPACE.test(c));
  const word = space < 0 ? TAB_TITLE_ID_LEAD_CHARS : Math.min(space, TAB_TITLE_LEAD_CHARS);
  const lengths = [word, TAB_TITLE_SHORT_LEAD_CHARS, TAB_TITLE_ID_LEAD_CHARS, 0];
  const leads = lengths
    .filter((n, i) => n <= word && lengths.indexOf(n) === i)
    .map((n) => chars.slice(0, n).join(""));
  return leads;
}

/** How many leading code points `a` and `b` share. */
function sharedPrefixLength(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Whether every other tab starts with the same lead as `title` (#6410): with
 * "Prod…" on every tab the start tells no tab apart, so a narrow tab drops it
 * and shows only "…" and its distinguishing end. The start is kept whenever
 * some other tab starts differently within the lead.
 */
export function tabTitleLeadShared(title: string, others: readonly string[]): boolean {
  if (others.length === 0) return false;
  const chars = Array.from(title);
  const lead = tabTitleLeads(title)[0];
  const leadLength = Array.from(lead).length;
  if (leadLength === 0) return false;
  return others.every((other) => sharedPrefixLength(chars, Array.from(other)) >= leadLength);
}

/** A title fitted to its tab: the split to render and the room it needs at least. */
export interface TabTitleFit {
  parts: TabTitleParts;
  /** The narrowest the title may get: the lead, "…" and its distinguishing tail. */
  floor: number;
}

/** Whether `other` ends in `tail` as whole words (`… 9` does not end `… 19`). */
function endsInWords(other: string, tail: string): boolean {
  if (!other.endsWith(tail)) return false;
  const before = other.length - tail.length;
  return before === 0 || SPACE.test(other[before - 1]) || SPACE.test(tail[0]);
}

/**
 * The shortest tail of `options` that no other tab's title ends in (#6403
 * review): `9` while the others end `8`, `10`…, but `eu-central 9` beside a
 * `us-east 9`. The longest tail when none is unique.
 */
function distinguishingTail(
  options: readonly TabTitleParts[],
  others: readonly string[]
): TabTitleParts | undefined {
  const tailed = options.filter((o) => o.tail.trim());
  for (let i = tailed.length - 1; i >= 0; i--) {
    if (!others.some((other) => endsInWords(other, tailed[i].tail))) return tailed[i];
  }
  return tailed[0];
}

/**
 * The fewest leading characters a tab keeps when some other tab starts
 * differently (#6443): the first word when it is shorter than
 * {@link TAB_TITLE_ID_LEAD_CHARS} (`DB…`), else that many (`Prod…` beside
 * `Stag…`, never `P…` beside `Sta…`, nor `q…amsterdam-v7.pdf`).
 */
export function tabTitleMinLead(title: string): string {
  const chars = Array.from(title);
  const space = chars.findIndex((c) => SPACE.test(c));
  const n = space > 0 && space < TAB_TITLE_ID_LEAD_CHARS ? space : TAB_TITLE_ID_LEAD_CHARS;
  return chars.slice(0, n).join("");
}

/**
 * Fit `title` into `available` pixels (#6403), with `width` measuring a text
 * in the tab's font. Preference, most first:
 *
 * 1. the first word (up to ten characters), "…" and the longest tail down to
 *    the shortest one that tells the tab apart from `others` (the panel's
 *    other tab titles): `Production…central 4`;
 * 2. that distinguishing tail with less of the first word, down to
 *    {@link tabTitleMinLead} (`Prod…central 4`): the end that tells tabs apart
 *    outlasts the rest of the start;
 * 3. that lead and a shorter end, told apart from the tabs that start the same
 *    way (`Prod…5` beside `Stag…5`, #6443): where starts differ, the start
 *    tells the tabs apart and is never cut to a letter or a bare "…";
 * 4. shorter tails that do not tell it apart, then no tail at all.
 *
 * When every other tab starts the same way (#6410), the start tells nothing
 * apart and is dropped: "…" and the longest tail that fits (`…central 8`).
 *
 * `floor` is the width the tab should give the title at least: the least
 * lead, "…" and the distinguishing tail — or, when that would leave a full
 * strip fewer than {@link TAB_STRIP_MIN_TABS} tabs (over `floorCap` pixels),
 * the least lead and the shorter end of step 3.
 */
export function fitTabTitle(
  title: string,
  available: number,
  width: (text: string) => number,
  others: readonly string[] = [],
  floorCap?: number
): TabTitleFit {
  const shared = fitAfterSharedWords(title, available, width, others, floorCap);
  if (shared) return shared;
  const options = tabTitleTailOptions(title);
  const whole = width(title);
  if (tabTitleLeadShared(title, others)) {
    return fitSharedLeadTitle(options, whole, width, others, available);
  }
  const minLead = tabTitleMinLead(title);
  const cut = (lead: string) => (lead.length < title.length ? width(lead + ELLIPSIS) : whole);
  // The first word's lead (never shorter than the least one) and the least.
  const wordCut = cut(tabTitleLeads(title)[0]);
  const minCut = cut(minLead);
  const need = (o: TabTitleParts, c: number) => Math.min(whole, c + (o.tail ? width(o.tail) : 0));
  const distinct = distinguishingTail(options, others) ?? options[0];
  const at = options.indexOf(distinct);
  let floor = need(distinct, minCut);
  // A full strip keeps three tabs (#6403 review): under its cap the end gives
  // way to a shorter one that the start tells apart (`Prod…5`, #6443).
  const alt = shorterTailByLead(options, others, minLead, width);
  if (floorCap !== undefined && floor > floorCap && alt) {
    floor = Math.min(floor, need(alt.parts, alt.cut));
  }
  if (whole <= available) return { parts: options[0], floor };
  const fits = (o: TabTitleParts, c: number) => need(o, c) <= available;
  // A lone tab has no start to tell apart: a bare "…" before its end will do.
  const bare =
    others.length === 0 && fits(distinct, width(ELLIPSIS))
      ? { ...distinct, elided: true }
      : undefined;
  const parts =
    options.slice(0, at + 1).find((o) => fits(o, wordCut)) ??
    (fits(distinct, minCut) ? distinct : undefined) ??
    (alt && fits(alt.parts, alt.cut) ? alt.parts : undefined) ??
    bare ??
    options.slice(at + 1).find((o) => fits(o, wordCut)) ??
    options[options.length - 1];
  return { parts, floor };
}

/**
 * The whole leading words `title` shares exactly with every title of `others`
 * (#8470): `Edit: ` for `Edit: Throwaway Ubuntu` beside `Edit: Bench console`.
 * Empty when there are no others, when they start differently, or when the
 * shared words are the whole title.
 */
export function tabTitleSharedWords(title: string, others: readonly string[]): string {
  if (others.length === 0) return "";
  const chars = Array.from(title);
  const n = Math.min(...others.map((other) => sharedPrefixLength(chars, Array.from(other))));
  // Back to the end of the last whole word: the space after it is shared too.
  let at = n;
  while (at > 0 && !SPACE.test(chars[at - 1])) at--;
  if (at === 0 || at >= chars.length) return "";
  return chars.slice(0, at).join("");
}

/**
 * {@link fitTabTitle} for titles that share whole leading words and then
 * start differently (#8470): `Edit: Throwaway Ubuntu` beside `Edit: Running
 * web container`. The rest is fitted head first (#6403), so a tab shows the
 * start of its connection name, never the name's last word alone. Where every
 * other tab shares the words they tell nothing apart and are dropped as one
 * exact string, shown as "…" (`…Throwaway…Ubuntu`); beside tabs that start
 * differently (a terminal) they stay, as the start of the head. `undefined`
 * when the rule does not apply: no shared words, or another rest starts the
 * same way too, where the end tells the tabs apart (#6410).
 */
function fitAfterSharedWords(
  title: string,
  available: number,
  width: (text: string) => number,
  others: readonly string[],
  floorCap?: number
): TabTitleFit | undefined {
  // The tabs that share at least a whole first word with this one.
  const group = others.filter((other) => tabTitleSharedWords(title, [other]));
  const words = tabTitleSharedWords(title, group);
  if (!words) return undefined;
  const rest = title.slice(words.length);
  const rests = group.map((other) => other.slice(words.length)).filter((r) => r.trim());
  // Only where the start tells this tab from every other one: a tab whose
  // rest starts like another's is told apart by its end (#6410).
  if (rests.length === 0 || rests.some((r) => tabTitleLeadShared(rest, [r]))) return undefined;
  // A bare number after the shared words says nothing on its own (#6443):
  // `…central 4` keeps its word, so the end-first rule (#6410) applies.
  const firstWord = rest.split(SPACE, 1)[0];
  if (!LETTER.test(firstWord)) return undefined;
  const dropped = group.length === others.length;
  const lead = dropped ? width(ELLIPSIS) : width(words);
  const whole = width(title);
  const inner = fitTabTitle(
    rest,
    available - lead,
    width,
    rests,
    floorCap === undefined ? undefined : floorCap - lead
  );
  const floor = Math.min(whole, lead + inner.floor);
  // Kept words that leave a full strip too few tabs: the plain rules decide.
  if (!dropped && floorCap !== undefined && floor > floorCap) return undefined;
  if (whole <= available) return { parts: tabTitleTailOptions(title)[0], floor };
  const parts = dropped
    ? { ...inner.parts, dropped: words }
    : { head: words + inner.parts.head, tail: inner.parts.tail };
  return { parts, floor };
}

/**
 * The shortest tail that, after `lead`, no other title starting with that
 * lead ends in (#6410, #6443), with the room the lead takes.
 */
function shorterTailByLead(
  options: readonly TabTitleParts[],
  others: readonly string[],
  lead: string,
  width: (text: string) => number
): { parts: TabTitleParts; cut: number } | undefined {
  const parts = distinguishingTail(
    options,
    others.filter((other) => other.startsWith(lead))
  );
  return parts ? { parts, cut: width(lead + ELLIPSIS) } : undefined;
}

/**
 * {@link fitTabTitle} for a title whose start every other tab shares (#6410):
 * "…" and the longest tail that fits, down to the distinguishing one, then
 * shorter tails. The floor is "…" and the distinguishing tail, with at least
 * one word (#6443).
 */
function fitSharedLeadTitle(
  options: readonly TabTitleParts[],
  whole: number,
  width: (text: string) => number,
  others: readonly string[],
  available: number
): TabTitleFit {
  const distinct = distinguishingTail(options, others) ?? options[0];
  const at = options.indexOf(distinct);
  const cut = width(ELLIPSIS);
  const need = (o: TabTitleParts) => Math.min(whole, cut + (o.tail ? width(o.tail) : 0));
  // A bare number after "…" says nothing (#6443): the floor keeps the last
  // whole word with it (`…central 6`, not `…6`).
  const worded = options
    .slice(0, at + 1)
    .reverse()
    .find((o) => LETTER.test(o.tail));
  const floor = need(worded ?? distinct);
  if (whole <= available) return { parts: options[0], floor };
  const tailed = options.filter((o) => o.tail);
  const parts =
    tailed.slice(0, at + 1).find((o) => need(o) <= available) ??
    tailed.slice(at + 1).find((o) => need(o) <= available);
  // Not even "…" and the shortest tail fit: the plain end-ellipsized title.
  if (!parts) return { parts: options[options.length - 1], floor };
  return { parts: { ...parts, elided: true }, floor };
}

/**
 * The serial port a tab is attached to (#5827), shown in the tab tooltip so a
 * truncated serial tab still names its port: a direct serial connection, or a
 * serial session on a remote agent. `undefined` for every other tab.
 */
export function tabSerialPort(config: ConnectionConfig | undefined | null): string | undefined {
  if (!config) return undefined;
  const serial =
    config.type === "serial" ||
    (config.type === "remote-session" && readConfigString(config, "sessionType") === "serial");
  if (!serial) return undefined;
  return readConfigString(config, "port")?.trim() || undefined;
}

/**
 * The tab's tooltip text: the full title, plus the serial port when the title
 * does not already name it (#5827), plus "on <agent>" for an agent connection
 * editor whose title does not name its agent (#10234).
 */
export function tabTooltipTitle(
  title: string,
  config: ConnectionConfig | undefined | null,
  agentName?: string
): string {
  const port = tabSerialPort(config);
  const withPort = port && !title.includes(port) ? `${title} · ${port}` : title;
  const onAgent = agentName ? ` on ${agentName}` : "";
  return onAgent && !title.includes(onAgent) ? `${withPort}${onAgent}` : withPort;
}
