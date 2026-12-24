import { tf } from "@/i18n/catalog";
import { quoteName } from "@/utils/joinWords";

/**
 * Helpers for list-row tooltips (#5757). A list row shows the name the user
 * gave the item, its short description when there is one, and only the state
 * markers that need attention; configuration and history (host, trigger,
 * target, step previews, last run, tags) go into the row's tooltip instead.
 * See docs/copy-style.md -> "List rows".
 *
 * Every list builds its row tooltip with {@link rowTooltip}, the one recipe
 * (#8199, docs/design-system.md -> "Rows"): under the name, the state word
 * with its reason once (what the row's mark says), then at most
 * {@link ROW_TOOLTIP_MAX_FACTS} fact lines that repeat neither each other nor
 * the state. How-it-works explanations and live stats belong on the row's
 * page or editor. {@link rowTooltipProblems} is the guard the lists' tests run.
 */

/** At most this many fact lines under the name and the state line. */
export const ROW_TOOLTIP_MAX_FACTS = 4;

/** What a row's tooltip says, by part. */
export interface RowTooltipParts {
  /**
   * The state word with its reason, once: the text of the row's mark
   * (`wordMark().text`), or nothing when the row shows no state.
   */
  state?: string | null | false;
  /** What else the row knows, one line each, the most useful first. */
  facts: readonly (string | null | undefined | false)[];
}

/** How long a fact must be to count as said inside a longer line. */
const SAID_MIN = 12;

/** Text compared case and spacing aside. */
function norm(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The row's tooltip lines under its name (#8199): the state line, then the
 * facts. Empty parts are left out, and so is a fact the state line or an
 * earlier fact already says in full.
 */
export function rowTooltip({ state, facts }: RowTooltipParts): string[] {
  const out: string[] = [];
  // Said already: the same line, or a longer phrase inside an earlier line
  // ("Triggers off · …" inside the state); a short word ("SSH") stays.
  const said = (line: string) =>
    out.some(
      (earlier) =>
        norm(earlier) === norm(line) ||
        (line.length >= SAID_MIN && norm(earlier).includes(norm(line)))
    );
  const lead = typeof state === "string" ? state.trim() : "";
  if (lead) out.push(lead);
  for (const fact of facts) {
    const line = typeof fact === "string" ? fact.trim() : "";
    if (line && !said(line)) out.push(line);
  }
  return out;
}

/** An address in a line: `host:port`, a URL or a path, which one line says once. */
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s·,]+|(?:[a-z][\w.-]*|\d+(?:\.\d+){3}):\d{2,5}\b/gi;

/** The first word of a line: what a state line leads with ("Overdue", "Running"). */
function firstWord(line: string): string {
  return norm(line).match(/^[\p{L}\p{N}]+/u)?.[0] ?? "";
}

/**
 * What breaks the row-tooltip recipe in `lines` (the lines under `name`,
 * state first when `hasState`), one sentence each; empty when it holds (#8199):
 * more than {@link ROW_TOOLTIP_MAX_FACTS} fact lines, a line that repeats the
 * name or another line, the state word leading a second line, an address said
 * on two lines, or a line that only restates another ("Via Build Box" beside
 * "Reach db through Build Box").
 */
export function rowTooltipProblems(
  name: string,
  lines: readonly string[],
  { hasState = false }: { hasState?: boolean } = {}
): string[] {
  const problems: string[] = [];
  const facts = lines.length - (hasState ? 1 : 0);
  if (facts > ROW_TOOLTIP_MAX_FACTS) {
    problems.push(`${facts} fact lines, more than ${ROW_TOOLTIP_MAX_FACTS}: ${lines.join(" | ")}`);
  }
  const shown = lines.map(norm);
  shown.forEach((line, i) => {
    if (line === norm(name)) problems.push(`${quoteName(lines[i])} repeats the name`);
    shown.forEach((other, j) => {
      if (j <= i) return;
      if (line === other) problems.push(`${quoteName(lines[i])} is said twice`);
      else if (line.length >= 4 && other.includes(line)) {
        problems.push(`${quoteName(lines[j])} says ${quoteName(lines[i])} again`);
      } else if (other.length >= 4 && line.includes(other)) {
        problems.push(`${quoteName(lines[i])} says ${quoteName(lines[j])} again`);
      }
    });
    // "Via Build Box" beside "Reach db through Build Box": the words after a lead word.
    const rest = line.replace(/^[\p{L}]+\s+/u, "");
    if (rest !== line && rest.length >= 6 && rest.includes(" ")) {
      shown.forEach((other, j) => {
        if (j !== i && other.includes(rest) && !line.includes(other)) {
          problems.push(`${quoteName(lines[i])} restates ${quoteName(lines[j])}`);
        }
      });
    }
  });
  if (hasState && lines.length > 0) {
    const word = firstWord(lines[0]);
    lines.slice(1).forEach((line) => {
      if (word && firstWord(line) === word) {
        problems.push(`${quoteName(line)} says the state word ${quoteName(word)} again`);
      }
    });
  }
  const seen = new Map<string, number>();
  lines.forEach((line, i) => {
    for (const address of new Set(norm(line).match(ADDRESS) ?? [])) {
      const first = seen.get(address);
      if (first !== undefined && first !== i) {
        problems.push(`${quoteName(address)} is on two lines`);
      } else seen.set(address, i);
    }
  });
  return [...new Set(problems)];
}

/** `Tags: a, b` for a row tooltip; `null` without tags. */
export function tagsLine(tags: readonly string[]): string | null {
  return tags.length > 0 ? tf("row.tooltip.tags", { tags: tags.join(", ") }) : null;
}

/**
 * The row's accessible description: the tooltip lines as sentences, e.g.
 * `On connect · prod. Tags: deploy`; a heading line ending in `:` runs into
 * the next (`Types: echo one. echo two`). `undefined` without lines.
 */
export function rowTooltipDescription(lines: readonly string[] | undefined): string | undefined {
  const shown = (lines ?? []).map((line) => line.trim()).filter(Boolean);
  if (shown.length === 0) return undefined;
  return shown.reduce((text, line) => `${text}${text.endsWith(":") ? " " : ". "}${line}`);
}
