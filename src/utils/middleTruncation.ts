/**
 * Middle truncation of a one-line label (#5827, #6214, #6388). Names that
 * differ only at their end (`History macro be18cb12`, `History macro 4f0a77c3`)
 * read the same when the end is cut, so the label is split into a `head` that
 * may be ellipsized and a `tail` that always stays visible.
 *
 * Every middle-truncated label in the app (services, schedules, history, tunnel
 * diagrams, tab titles) splits through {@link splitForMiddleTruncation}, so they
 * all cut the same way (#6388):
 *
 * - **Prose** (text with spaces) is cut between words only: the tail is whole
 *   words, at most {@link middleTruncationWordsBudget} characters (or the
 *   caller's narrower budget). The space at
 *   the cut ends the head, so the tail never starts with one and a cut label
 *   reads `Nightly backup…replica`, never `Nightly backup…  replica`.
 * - **Id-like tokens** (no spaces: `sys-pr-telnet-0d8db725`) keep their last
 *   `tailChars` characters, where the unique part of such a name lives.
 * - **A short host with a port** (`socks5://localhost:1080`) is never cut in
 *   its middle: the host and port are the tail, only the scheme gives way —
 *   whole, never as a stub (`wholeHead`).
 */

import { SHORT_HOST_CHARS, splitHostForTruncation } from "./hostTruncation";

/** How many characters at the end of a label stay visible by default. */
export const MIDDLE_TRUNCATION_TAIL_CHARS = 8;

export { SHORT_HOST_CHARS };

/** A label split for middle truncation. */
export interface MiddleTruncationParts {
  /** The leading part, ellipsized when the label is too narrow. */
  head: string;
  /** The trailing part that is never truncated; empty for a short label. */
  tail: string;
  /**
   * The head is shown whole or not at all, never ellipsized: a scheme cut to
   * a stub (`socks5…`) names nothing (#6403 review).
   */
  wholeHead?: boolean;
}

/** How many characters whole words at the end of prose may take: twice the tail. */
export function middleTruncationWordsBudget(
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): number {
  return tailChars * 2;
}

const WHITESPACE = /\s/u;

/**
 * `[user@]host:port` with an optional scheme and nothing after the port: the
 * shape of an address whose host and port together tell it apart.
 */
const HOST_PORT =
  /^((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s@/]+@)?)(\[[^\]\s]+\]|[^\s:/[\]@]+)(:\d{1,5})$/iu;

/** A separator inside an id-like token: a tail may start after one (#6413). */
const SEPARATOR = /[./:_-]/u;

/**
 * Where the tail of an id-like token starts (#6413): after a separator, so it
 * keeps whole segments (`…long-name`, `…example.com:22`), never `ong-name`. The
 * shortest run of whole segments of at least `tailChars`, up to twice that;
 * else the separator nearest the plain cut within a few characters; else the
 * plain cut (`tailChars` from the end). A path or URL keeps its last segment
 * with its slash: `…/readiness`, `…/status`. `from` is where the token starts.
 */
function segmentTailStart(chars: readonly string[], tailChars: number, from: number): number {
  const plain = chars.length - tailChars;
  const afterSeparator = (i: number) =>
    i > from + 1 && SEPARATOR.test(chars[i - 1]) && !SEPARATOR.test(chars[i]);
  const withSlash = (i: number) => (chars[i - 1] === "/" ? i - 1 : i);
  // A path or URL keeps its last segment, whatever its length within budget.
  const slash = chars.lastIndexOf("/");
  const segment = chars.length - slash;
  if (slash > from && segment > 3 && segment <= tailChars * 2 + 1 && afterSeparator(slash + 1))
    return slash;
  for (let i = plain; i >= chars.length - tailChars * 2; i--) {
    if (afterSeparator(i)) return withSlash(i);
  }
  for (let d = 1; d <= 4; d++) {
    if (afterSeparator(plain + d)) return withSlash(plain + d);
  }
  return plain;
}

/** Where the tail of prose starts (an index into `chars`), or `-1`. */
function wordsTailStart(chars: readonly string[], tailChars: number, budget: number): number {
  // Each word start after a space, from the end: the tail candidates.
  let best = -1;
  for (let i = chars.length - 1; i > 0; i--) {
    if (WHITESPACE.test(chars[i]) || !WHITESPACE.test(chars[i - 1])) continue;
    const length = chars.length - i;
    if (length > budget) break;
    best = i;
    // The shortest run of whole words that is at least the plain tail.
    if (length >= tailChars) break;
  }
  if (best < 0) return -1;
  // The head must keep something besides spaces.
  return chars.slice(0, best).some((c) => !WHITESPACE.test(c)) ? best : -1;
}

/**
 * Split `text` into a truncatable head and an always-visible tail (see the
 * module comment for how). A label too short to be worth splitting (at most
 * twice the tail) keeps all of it in the head. Splits on code points, so an
 * emoji is never cut in half. `head + tail` is always `text`. `wordsBudget`
 * caps the whole-word tail of prose (default: twice `tailChars`); a narrow
 * place such as a tab passes less.
 */
export function splitForMiddleTruncation(
  text: string,
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS,
  wordsBudget: number = middleTruncationWordsBudget(tailChars)
): MiddleTruncationParts {
  const whole = { head: text, tail: "" };
  const chars = Array.from(text);
  if (tailChars <= 0 || chars.length <= tailChars * 2) return whole;
  const at = (index: number) => ({
    head: chars.slice(0, index).join(""),
    tail: chars.slice(index).join(""),
  });

  if (chars.some((c) => WHITESPACE.test(c))) {
    const start = wordsTailStart(chars, tailChars, wordsBudget);
    if (start >= 0) return at(start);
    // The last word alone is longer than the budget: an id-like token at the
    // end of prose, cut like one (below) unless it ends in spaces.
    let lastSpace = chars.length - 1;
    while (lastSpace >= 0 && !WHITESPACE.test(chars[lastSpace])) lastSpace--;
    if (chars.length - lastSpace - 1 <= tailChars) return whole;
    return at(segmentTailStart(chars, tailChars, lastSpace + 1));
  }

  const host = HOST_PORT.exec(text);
  if (host && Array.from(host[2]).length < SHORT_HOST_CHARS) {
    // Only the scheme (and user) may give way; nothing to cut without them.
    return host[1] ? { head: host[1], tail: host[2] + host[3], wholeHead: true } : whole;
  }

  // A dotted host keeps its registrable domain and port, the one host rule
  // the status bar uses too (#6415): `build-server-01.…example.com:22`.
  const dotted = splitHostForTruncation(text);
  if (dotted) return dotted;

  return at(segmentTailStart(chars, tailChars, 0));
}

/**
 * Split a name for middle truncation (#6413). Like
 * {@link splitForMiddleTruncation}, but a name too short for `tailChars`
 * (`Deploy staging`) still keeps an end — a third of its length, at least 3
 * characters — instead of being cut at its end like prose (`Deploy stagi…`).
 * The same rule the path bar's cut leaf follows (#6396).
 */
export function splitNameForMiddleTruncation(
  text: string,
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts {
  const parts = splitForMiddleTruncation(text, tailChars);
  // A one-word name this short (`Release`) reads best cut at its end.
  if (parts.tail !== "" || tailChars <= 0 || Array.from(text).length < 10) return parts;
  const shorter = Math.min(tailChars, Math.max(3, Math.floor(Array.from(text).length / 3)));
  return shorter < tailChars ? splitForMiddleTruncation(text, shorter) : parts;
}
