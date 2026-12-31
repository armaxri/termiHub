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

/** A joint a sibling-aware tail may start after: a space or a separator. */
const JOINT = /[\s./:_-]/u;

/**
 * How many characters a sibling-aware tail may take (#6452): three times the
 * plain tail, room for the word that tells the name apart plus the shared end
 * (`production cluster`).
 */
export function siblingTailBudget(tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS): number {
  return tailChars * 3;
}

/**
 * Split a name among siblings that share its start (#6452). Names in one list
 * that share a prefix (`Kubernetes exec for the Frankfurt production cluster`,
 * `… staging cluster`) are told apart by the word where they part, so each
 * keeps that word in its tail and loses the shared prefix instead:
 * `Kube…production cluster` and `Kube…staging cluster`, never
 * `Kubernetes…cluster` beside `Kubern…staging cluster`.
 *
 * Like {@link splitNameForMiddleTruncation}, whose split it starts from; the
 * tail only grows back to the joint (a space or separator) before the first
 * character that differs from a sibling, when that word is past the name's
 * first and the tail stays within {@link siblingTailBudget}. A name whose tail
 * already holds the difference, or that shares no start with a sibling, is
 * split as it is alone. `siblings` may include `text` itself.
 */
export function splitNameAmongSiblings(
  text: string,
  siblings: readonly string[],
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts {
  return splitAtSharedStarts(text, tailChars, (chars) => {
    const commons: number[] = [];
    for (const sibling of siblings) {
      if (sibling === text) continue;
      const other = Array.from(sibling);
      let common = 0;
      while (common < chars.length && common < other.length && chars[common] === other[common]) {
        common++;
      }
      commons.push(common);
    }
    return commons;
  });
}

/**
 * The core of {@link splitNameAmongSiblings}: `commonsOf` gives, for the
 * name's characters, how many leading characters it shares with each sibling
 * (any order, repeats allowed). Only those lengths decide the split.
 */
function splitAtSharedStarts(
  text: string,
  tailChars: number,
  commonsOf: (chars: readonly string[]) => Iterable<number>
): MiddleTruncationParts {
  const parts = splitNameForMiddleTruncation(text, tailChars);
  if (parts.tail === "" || parts.wholeHead) return parts;
  const chars = Array.from(text);
  const tailStart = chars.length - Array.from(parts.tail).length;
  // The end of the first word: the head always shows at least that much.
  let firstWordEnd = 0;
  while (firstWordEnd < chars.length && !JOINT.test(chars[firstWordEnd])) firstWordEnd++;
  const budget = siblingTailBudget(tailChars);
  let start = tailStart;
  for (const common of commonsOf(chars)) {
    // No shared start, or a difference the tail already shows.
    if (common === 0 || common >= tailStart || common >= chars.length) continue;
    // Back to the joint before the differing character.
    let joint = common;
    while (joint > 0 && !JOINT.test(chars[joint - 1])) joint--;
    if (joint <= firstWordEnd || chars.length - joint > budget) continue;
    start = Math.min(start, joint);
  }
  if (start === tailStart) return parts;
  return { head: chars.slice(0, start).join(""), tail: chars.slice(start).join("") };
}

/** A node of the prefix tree {@link splitNamesAmongSiblings} builds. */
interface PrefixNode {
  /** How many names pass through (or end at) this node. */
  count: number;
  children: Map<string, PrefixNode>;
}

/**
 * {@link splitNameAmongSiblings} for every name of one list at once (#6585):
 * the same parts, keyed by name, in time linear in the names' total length
 * instead of quadratic in their count.
 *
 * The names go into a prefix tree once. A name shares exactly `d` leading
 * characters with some sibling where, along its path, fewer names continue
 * past depth `d` than reach it: that sibling parts from it (or ends) there.
 * Those depths are the only shared-start lengths the split reads, so each name
 * walks its own path once instead of comparing itself with every sibling.
 */
export function splitNamesAmongSiblings(
  names: readonly string[],
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): Map<string, MiddleTruncationParts> {
  const root: PrefixNode = { count: 0, children: new Map() };
  for (const name of names) {
    let node = root;
    node.count++;
    for (const char of Array.from(name)) {
      let next = node.children.get(char);
      if (!next) {
        next = { count: 0, children: new Map() };
        node.children.set(char, next);
      }
      next.count++;
      node = next;
    }
  }
  const splits = new Map<string, MiddleTruncationParts>();
  for (const name of names) {
    if (splits.has(name)) continue;
    splits.set(
      name,
      splitAtSharedStarts(name, tailChars, (chars) => {
        const commons: number[] = [];
        // `path[d]` is the node after the name's first `d` characters.
        let node = root;
        for (let depth = 0; depth < chars.length; depth++) {
          const next = node.children.get(chars[depth]) as PrefixNode;
          if (depth > 0 && next.count < node.count) commons.push(depth);
          node = next;
        }
        return commons;
      })
    );
  }
  return splits;
}

/**
 * How many characters a cut head keeps before its tail gives way to a shorter
 * one (#6861): a head of fewer no longer reads as the name
 * (`Ni…database replica`).
 */
export const MIN_HEAD_READ_CHARS = 4;

/**
 * The narrowest a cut head may draw (#6471, #6861): its first
 * {@link MIN_HEAD_READ_CHARS} characters and "…" (`Nigh…`). A narrower head
 * shows a stub that no longer reads as the name, or no "…" at all (`K`).
 */
export function minCutHead(head: string): string {
  return `${Array.from(head).slice(0, MIN_HEAD_READ_CHARS).join("").trimEnd()}…`;
}

/**
 * Whether `tail` leaves its `head` room for at least {@link minCutHead} in a
 * label `room` wide (#6471, #6861). `measure` gives a text's width in the
 * label's font. A long tail (`production cluster`, `database replica`) in a
 * narrow row would otherwise squeeze the head to a stub (`Ni…`) or to `K`
 * with no "…" at all.
 */
export function tailLeavesHeadRoom(
  head: string,
  tail: string,
  room: number,
  measure: (text: string) => number
): boolean {
  return measure(minCutHead(head)) + measure(tail) <= room + 0.5;
}

/**
 * The tails a cut name may keep, longest first (#6471, #6861): its own split
 * (`first`: among its siblings, or alone), then the name cut as it is alone
 * ({@link splitNameForMiddleTruncation}), then with whole words for no more
 * than `tailChars` (`replica`, not `database replica`). Each is shorter than
 * the one before; a label too narrow for one gives way to the next, so the
 * head keeps a readable start. A name that is not cut has only `first`.
 *
 * The narrowest rung never cuts a word of prose in two (run 50455569215): a
 * last word longer than `tailChars` (`Frankfurt`) has no whole-word tail that
 * short, and the plain cut would keep `rankfurt`. The ladder then ends at
 * the whole word instead.
 */
export function nameSplitLadder(
  text: string,
  first: MiddleTruncationParts,
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts[] {
  const ladder = [first];
  if (first.tail === "") return ladder;
  const plain = splitNameForMiddleTruncation(text, tailChars);
  const narrow = splitForMiddleTruncation(text, tailChars, tailChars);
  for (const next of [plain, narrow]) {
    const last = ladder[ladder.length - 1];
    if (next === narrow && cutsWord(text, narrow) && !cutsWord(text, last)) continue;
    if (next.tail !== "" && next.tail.length < last.tail.length) ladder.push(next);
  }
  if (!first.wholeHead) {
    for (const next of shorterWordTails(text, ladder[ladder.length - 1])) ladder.push(next);
  }
  for (const next of shorterHostTails(text, ladder[ladder.length - 1])) ladder.push(next);
  return ladder;
}

/** A joint between the words of an id-like name (`eu-west`, `eu_west`). */
const WORD_JOINT = /[-_]/u;

/** The fewest characters a word tail keeps ({@link shorterWordTails}). */
const WORD_TAIL_MIN_CHARS = 3;

/**
 * The shorter tails an id-like tail of several words may give way to
 * (#9979), longest first: it loses one leading word at a time, each starting
 * after a `-` or `_` (`primary-eu-west` → `eu-west` → `west`). The token cut
 * keeps the shortest run of whole segments of at least its tail's length, so
 * a name whose last words are short (`build-primary-eu-west`) keeps three of
 * them; without these rungs a tight label (a layout designer tab) squeezed
 * the head to a sliver of its first glyph with no "…" (`tprimary-eu-west`).
 * A rung starts with a letter and keeps at least
 * {@link WORD_TAIL_MIN_CHARS} characters, so a date or a number is never cut
 * (`2026-12-08`, not `12-08`); a tail with a space, a host or an address
 * keeps its ladder as it was.
 */
function shorterWordTails(text: string, last: MiddleTruncationParts): MiddleTruncationParts[] {
  const tail = Array.from(last.tail);
  if (tail.length === 0 || tail.some((c) => WHITESPACE.test(c))) return [];
  if (DOMAIN_TAIL.test(last.tail) || IPV4_TAIL.test(last.tail) || /[@:/.]/u.test(last.tail))
    return [];
  const offset = Array.from(text).length - tail.length;
  const chars = Array.from(text);
  const rungs: MiddleTruncationParts[] = [];
  for (let i = 1; i < tail.length; i++) {
    if (!WORD_JOINT.test(tail[i - 1]) || !/\p{L}/u.test(tail[i])) continue;
    if (tail.length - i < WORD_TAIL_MIN_CHARS) break;
    const start = offset + i;
    rungs.push({ head: chars.slice(0, start).join(""), tail: chars.slice(start).join("") });
  }
  return rungs;
}

/** A dotted host's kept domain and optional port: the tail of a long host. */
const DOMAIN_TAIL = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?$/iu;

/**
 * The shorter tails a long dotted host may give way to (#9067), longest
 * first: its kept domain loses one leading label at a time
 * (`example.com` → `com`, `example.co.uk` → `co.uk` → `uk`), each starting at
 * a dot. Without them a host whose domain is its only tail leaves a tight
 * label's head a one-character stub (`o…example.com`); with them the head
 * keeps a readable start (`openwrt.lab…com`). Only a host the shared host cut
 * split at a dot (its head ends with the dot), or a long host that is its
 * domain after a user ({@link longHostAfterUser}), qualifies: a short host or
 * an IP address is never cut in its middle (#6388), and any other text keeps
 * its ladder as it was.
 */
function shorterHostTails(text: string, last: MiddleTruncationParts): MiddleTruncationParts[] {
  if (!DOMAIN_TAIL.test(last.tail)) return [];
  if (!last.head.endsWith(".") && !longHostAfterUser(last)) return [];
  if (splitHostForTruncation(text) === null) return [];
  const rungs: MiddleTruncationParts[] = [];
  const offset = text.length - last.tail.length;
  for (let dot = last.tail.indexOf("."); dot >= 0; dot = last.tail.indexOf(".", dot + 1)) {
    const start = offset + dot + 1;
    rungs.push({ head: text.slice(0, start), tail: text.slice(start) });
  }
  if (longHostAfterUser(last)) rungs.push(...hostEndTails(text, rungs[rungs.length - 1] ?? last));
  return rungs;
}

/** The fewest of a host's last characters a tail keeps ({@link hostEndTails}). */
const HOST_END_MIN_CHARS = 3;

/**
 * The last rungs of a `user@host` button label (#9897): when even the host's
 * last label leaves the head no room for the user and "…", the tail keeps
 * fewer of the host's last characters, down to {@link HOST_END_MIN_CHARS},
 * and its port stays whole (`ops@…xample`). The user is what the connect
 * button signs in as, so it outranks a whole last label.
 */
function hostEndTails(text: string, last: MiddleTruncationParts): MiddleTruncationParts[] {
  const port = /:\d{1,5}$/u.exec(last.tail)?.[0] ?? "";
  const host = last.tail.slice(0, last.tail.length - port.length);
  const rungs: MiddleTruncationParts[] = [];
  for (let keep = host.length - 1; keep >= HOST_END_MIN_CHARS; keep--) {
    const start = text.length - port.length - keep;
    rungs.push({ head: text.slice(0, start), tail: text.slice(start) });
  }
  return rungs;
}

/** A dotted IPv4 address with an optional port. */
const IPV4_TAIL = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$/u;

/**
 * Whether `parts` is a `user@` head before a whole long host (#9897):
 * `ops@newhost.example`, whose host is its own registrable domain. Its only
 * tail would leave a tight label's head no room, so the user went and the
 * host's end was clipped (`newhost.exam`); the host may then give way at its
 * dots like any long domain. A short host or an IP address never does.
 */
function longHostAfterUser(parts: MiddleTruncationParts): boolean {
  if (!parts.head.endsWith("@") || IPV4_TAIL.test(parts.tail)) return false;
  return parts.tail.replace(/:\d{1,5}$/u, "").length >= SHORT_HOST_CHARS;
}

/**
 * Whether `parts` cuts a word of prose in two: the text has spaces and the
 * head ends inside a word. A hyphen or a dot is a joint a word may give way
 * at (`eu-|central 4`, #6403; `build.|example.com`, #6415).
 */
function cutsWord(text: string, parts: MiddleTruncationParts): boolean {
  return parts.tail !== "" && WHITESPACE.test(text) && !/[\s.-]$/u.test(parts.head);
}

/**
 * The first of `tails` (longest first, {@link nameSplitLadder}) that leaves
 * `head` room for {@link minCutHead} in a label `room` wide; the last, the
 * shortest, when none does.
 */
export function firstTailWithHeadRoom(
  head: string,
  tails: readonly string[],
  room: number,
  measure: (text: string) => number
): number {
  const index = tails.findIndex((tail) => tailLeavesHeadRoom(head, tail, room, measure));
  return index < 0 ? tails.length - 1 : index;
}

/**
 * {@link splitNameAmongSiblings} for a label `room` wide (#6471, #6861): the
 * longest tail of its {@link nameSplitLadder} that still leaves the head
 * room for {@link minCutHead}. A name that fits whole keeps the sibling split
 * (nothing is cut).
 */
export function splitNameAmongSiblingsWithin(
  text: string,
  siblings: readonly string[],
  room: number,
  measure: (text: string) => number,
  tailChars: number = MIDDLE_TRUNCATION_TAIL_CHARS
): MiddleTruncationParts {
  const parts = splitNameAmongSiblings(text, siblings, tailChars);
  if (measure(text) <= room + 0.5) return parts;
  const ladder = nameSplitLadder(text, parts, tailChars);
  const tails = ladder.map((p) => p.tail);
  return ladder[firstTailWithHeadRoom(parts.head, tails, room, measure)];
}

/**
 * `text` cut in its middle to at most `max` characters (#8082), for plain
 * text that no CSS shortens (a toast title). The end it keeps is the tail
 * {@link splitForMiddleTruncation} keeps (whole words of prose, the last
 * segment of a path), so a cut reads the same as on screen; when that tail
 * would take more than half the room, the last characters are kept instead.
 * Counts code points, so an emoji is never cut in half.
 */
export function cutMiddle(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  if (max <= 1) return max === 1 ? "…" : "";
  const room = max - 1;
  const half = Math.floor(room / 2);
  let tail = Array.from(splitForMiddleTruncation(text).tail);
  if (tail.length === 0 || tail.length > half) {
    tail = chars.slice(chars.length - Math.min(MIDDLE_TRUNCATION_TAIL_CHARS, half));
    while (tail.length > 0 && WHITESPACE.test(tail[0])) tail.shift();
  }
  const head = chars
    .slice(0, room - tail.length)
    .join("")
    .trimEnd();
  return `${head}…${tail.join("")}`;
}
