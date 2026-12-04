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

/** A duplicate counter suffix such as ` (2)` (see `getTabDisplayTitle`). */
const COUNTER_SUFFIX = /\s\(\d+\)$/u;

export interface TabTitleParts {
  /** The leading part, ellipsized when the tab is too narrow. */
  head: string;
  /** The trailing part that is never truncated; empty for a short title. */
  tail: string;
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
  // Only a base that leaves a meaningful head before the tail is split.
  const parts = splitForMiddleTruncation(base, TAB_TITLE_TAIL_CHARS, TAB_TITLE_WORDS_CHARS);
  return { head: parts.head, tail: parts.tail + counter };
}

/**
 * How many characters of a prose title's first word a narrow tab keeps at
 * least (#6403): `Production…4`, never just the end of the title.
 */
export const TAB_TITLE_LEAD_CHARS = 10;

/** How many leading characters of an id-like title a narrow tab keeps at least. */
export const TAB_TITLE_ID_LEAD_CHARS = 4;

const ELLIPSIS = "\u2026";
const SPACE = /\s/u;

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
    // Every later word start inside the tail.
    for (let i = title.length - split.tail.length + 1; i < title.length; i++) {
      if (!SPACE.test(title[i]) && SPACE.test(title[i - 1])) add(i);
    }
  }
  options.push({ head: title, tail: "" });
  return options;
}

/** What a narrow tab shows of `title` at least: the first word (or a few characters). */
function tabTitleLead(title: string): string {
  const chars = Array.from(title);
  if (!chars.some((c) => SPACE.test(c))) return chars.slice(0, TAB_TITLE_ID_LEAD_CHARS).join("");
  const end = chars.findIndex((c) => SPACE.test(c));
  return chars.slice(0, Math.min(end, TAB_TITLE_LEAD_CHARS)).join("");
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
 * Fit `title` into `available` pixels (#6403), with `width` measuring a text
 * in the tab's font. The head has priority: a split is used only when the
 * lead (first word) plus "…" still shows before its tail, so a tail that does
 * not fit gives way a word at a time and is dropped before the head is; the
 * longest tail that fits is kept (`Production…eu-central 9`). `floor` is the
 * width the tab should give the title at least: the lead and the shortest
 * tail that tells it apart from `others` (the panel's other tab titles).
 */
export function fitTabTitle(
  title: string,
  available: number,
  width: (text: string) => number,
  others: readonly string[] = []
): TabTitleFit {
  const options = tabTitleTailOptions(title);
  const lead = tabTitleLead(title);
  const whole = width(title);
  const cut = lead.length < title.length ? width(lead + ELLIPSIS) : whole;
  const need = (o: TabTitleParts) => Math.min(whole, cut + (o.tail ? width(o.tail) : 0));
  const distinct = distinguishingTail(options, others);
  const floor = need(distinct ?? options[0]);
  if (whole <= available) return { parts: options[0], floor };
  const parts = options.find((o) => need(o) <= available) ?? options[options.length - 1];
  return { parts, floor };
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
 * does not already name it (#5827).
 */
export function tabTooltipTitle(
  title: string,
  config: ConnectionConfig | undefined | null
): string {
  const port = tabSerialPort(config);
  return port && !title.includes(port) ? `${title} · ${port}` : title;
}
