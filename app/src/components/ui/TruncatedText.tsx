import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Tooltip } from "./Tooltip";
import {
  rowTooltipPlacement,
  type RowTooltipPlacement,
  type TooltipSide,
} from "./rowTooltipPlacement";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  nameSplitLadder,
  splitNameForMiddleTruncation,
  type MiddleTruncationParts,
} from "@/utils/middleTruncation";
import { headOverflows } from "@/utils/ellipsisGap";
import { splitNameAmongSiblingsCached } from "@/utils/siblingSplitCache";
import { MatchText } from "./MatchText";
import {
  matchHiddenInHead,
  paintMatch,
  tailStartForMatch,
  type MatchRange,
} from "@/utils/textHighlight";
import "./ui.css";
// The highlight a `highlight` prop paints (#6840, #8570).
import "./MatchText.css";

/** Props for {@link TruncatedText}. */
export interface TruncatedTextProps {
  /** The text (single line). */
  children: React.ReactNode;
  /** Tooltip content; defaults to `children`. */
  tooltip?: React.ReactNode;
  /** Preferred tooltip side. Defaults to `"top"`. */
  side?: "top" | "bottom" | "left" | "right";
  /** Extra class(es) appended to `ui-truncate`. */
  className?: string;
  /** Test hook for the text element. */
  "data-testid"?: string;
  /**
   * Cut a string label in its middle (#6214): about its last `keepEnd`
   * characters always stay visible, only the part before them is ellipsized.
   * A label with spaces keeps whole words instead (#6388), never a tail that
   * starts with a space. For names that differ at their end. Off (`0`) by
   * default.
   */
  keepEnd?: number;
  /**
   * With `keepEnd`: the names shown beside this one (a list's rows). A name
   * sharing their start keeps the word where it parts from them (#6452).
   */
  siblings?: readonly string[];
  /**
   * Cut a string label in its middle with the tail starting at this index,
   * when the caller knows where its distinguishing end begins: a file path
   * keeps its file name and loses its directories (#6516). Overrides
   * `keepEnd`.
   */
  tailStart?: number;
  /**
   * Never show the hover tooltip: the caller already names the text in full,
   * e.g. a tree row's native `title` (#6413), so two tooltips never stack.
   */
  noTooltip?: boolean;
  /**
   * Part of a string label to highlight, e.g. a filter's match (#6840). Painted
   * with the CSS Custom Highlight API, so the DOM (and a middle cut's
   * single-text-node head, which the cut measures) stays as it is. A match
   * the middle cut would hide moves the cut instead, so it shows (#6847).
   */
  highlight?: MatchRange | null;
}

/**
 * How a name is split: at the caller's measured `tailStart`, among its
 * `siblings` (#6452), or on its own. A sibling list is split once for all its
 * names and each name looks itself up (#6585).
 */
function splitName(
  text: string,
  keepEnd: number,
  tailStart?: number,
  siblings?: readonly string[]
): MiddleTruncationParts {
  if (tailStart !== undefined)
    return { head: text.slice(0, tailStart), tail: text.slice(tailStart) };
  return siblings && siblings.length > 1
    ? splitNameAmongSiblingsCached(text, siblings, keepEnd)
    : splitNameForMiddleTruncation(text, keepEnd);
}

/**
 * How a name is split, and the shorter tails it may give way to (#6471,
 * #6861): a tail that keeps the word a name parts from its siblings by
 * (#6452), or a plain one of whole words (`database replica`), can leave a
 * narrow label's head no readable start (`Ni…database replica`). While the
 * measure says a tail leaves the head less than `minCutHead`, the name keeps
 * the next, shorter one of its {@link nameSplitLadder}
 * (`Nightly backup…replica`).
 */
function useNameSplit(
  text: string,
  keepEnd: number,
  tailStart?: number,
  siblings?: readonly string[]
): {
  parts: MiddleTruncationParts;
  tailRoom:
    | { tails: readonly string[]; onFit: (index: number) => void; parting: boolean }
    | undefined;
} {
  const [fit, setFit] = useState(0);
  // Split once per name and sibling list, not on every render (#6585).
  const { ladder, parting } = useMemo(() => {
    const first = splitName(text, keepEnd, tailStart, siblings);
    // A tail the caller measured (a file name) is kept whenever it fits. A
    // file name wider than its label gives way to the shorter whole-word
    // tails of the whole path, so it is still cut in its middle (#8309),
    // never cut off at its end.
    if (tailStart !== undefined)
      return { ladder: nameSplitLadder(text, first, keepEnd || undefined), parting: false };
    if (keepEnd <= 0) return { ladder: [first], parting: false };
    // A tail longer than the name's own keeps a sibling's parting word (#6461).
    const alone = splitNameForMiddleTruncation(text, keepEnd).tail;
    return { ladder: nameSplitLadder(text, first, keepEnd), parting: first.tail !== alone };
  }, [text, keepEnd, tailStart, siblings]);
  const tailRoom = useMemo(
    () =>
      ladder.length > 1 ? { tails: ladder.map((p) => p.tail), onFit: setFit, parting } : undefined,
    [ladder, parting]
  );
  return { parts: ladder[Math.min(fit, ladder.length - 1)], tailRoom };
}

/**
 * The head and tail of a name cut in its middle (#6413), for a caller that
 * owns the clipping element itself (e.g. a name that is a tooltip trigger):
 * the parent gets `ui-truncate ui-truncate--middle`, these go inside it. A
 * label too short to split renders as plain text.
 */
export function MiddleCutText({
  text,
  keepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
  tailStart,
  siblings,
  highlight = null,
}: {
  text: string;
  keepEnd?: number;
  /** Where the tail starts, when the caller measured it (#6439). */
  tailStart?: number;
  /**
   * The names shown beside this one (a list's rows, a strip's chips): a name
   * sharing their start keeps the word where it parts from them (#6452).
   */
  siblings?: readonly string[];
  /**
   * Part of the name a search matched (#8603): painted over the head and tail
   * with the shared highlight, as {@link TruncatedText}'s `highlight`, so the
   * cut keeps its DOM; a name too short to cut is marked with `MatchText`.
   */
  highlight?: MatchRange | null;
}): React.ReactElement {
  const { parts, tailRoom } = useNameSplit(text, keepEnd, tailStart, siblings);
  const { head, tail } = parts;
  // The tail starts right at the drawn "…" (#6405).
  const closeGap = useCloseEllipsisGap(tail ? `${head}|${tail}` : "", tailRoom);
  // Re-painted whenever the cut changes: the ranges point into the head and
  // tail text nodes; the cut's own box (the head's parent) holds both.
  const headRef = useRef<HTMLSpanElement | null>(null);
  const highlightStart = highlight?.start;
  const highlightEnd = highlight?.end;
  useLayoutEffect(() => {
    if (highlightStart === undefined || highlightEnd === undefined || !tail) return undefined;
    const owner = {};
    paintMatch(owner, headRef.current?.parentElement ?? null, {
      start: highlightStart,
      end: highlightEnd,
    });
    return () => paintMatch(owner, null, null);
  }, [highlightStart, highlightEnd, head, tail]);
  if (!tail) return <MatchText text={text} match={highlight} />;
  return (
    <>
      <span ref={headRef} className="ui-truncate__head">
        {head}
      </span>
      <span className="ui-truncate__tail" data-cut="word" ref={closeGap}>
        {tail}
      </span>
    </>
  );
}

/** Props for {@link CutName}. */
export interface CutNameProps {
  /** The name. */
  text: string;
  /** About how many characters at its end always stay visible. */
  keepEnd?: number;
  /** Where the tail starts, when the caller measured it; overrides `keepEnd`. */
  tailStart?: number;
  /**
   * The names shown beside this one (a list's rows, a strip's chips, may
   * include this one): a name sharing their start keeps the word where it
   * parts from them, `Kube…production cluster` (#6452).
   */
  siblings?: readonly string[];
  /**
   * Name the full text in the shared {@link Tooltip} once a hover finds the
   * name cut (#6462), instead of the label's native `title`, which is drawn
   * outside the app (no theme, no screenshot). Leave it off inside a row that
   * already shows the name in its own tooltip. A string is shown instead of
   * the name (e.g. a file name with its link target).
   */
  tooltip?: boolean | string;
  /**
   * Where the tooltip opens. Defaults to `"row"`: beside the name's row (a list
   * option, a menu item), so it never lies on the rows above and below
   * (#6493). A name in a strip of chips passes `"top"`.
   */
  side?: TooltipSide | "row";
  /**
   * Part of the name a search matched (#8603), highlighted the way every
   * search marks its match (`MatchText`'s look) without touching the cut.
   */
  highlight?: MatchRange | null;
}

/** The rows whose focus shows a cut name's tooltip: menu items and list options. */
const FOCUS_ROW_SELECTOR =
  '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';

/**
 * Whether the latest input came from the keyboard. A menu also moves focus to
 * the row under the pointer, and `:focus-visible` can match that focus too
 * (after a filter field had it), so the input itself decides (#6462).
 */
let keyboardInput = false;
let inputTracked = false;
function trackInputModality(): void {
  if (inputTracked || typeof document === "undefined") return;
  inputTracked = true;
  const opts = { capture: true, passive: true } as const;
  document.addEventListener("keydown", () => (keyboardInput = true), opts);
  for (const type of ["pointerdown", "pointermove", "mousedown"]) {
    document.addEventListener(type, () => (keyboardInput = false), opts);
  }
}

/**
 * A name inside a label that clips itself and names it in full on hover (a
 * dialog row, a menu item, a file list, #6439): cut in its middle, never at
 * its end (#6413). The label keeps its own class and box; this is its
 * content. With `tooltip` it names itself in full in the shared tooltip, so
 * the label needs no `title` (#6462); inside a menu row or list option it
 * also does so while that row has keyboard focus. A name too short to split renders as plain text.
 */
export function CutName({
  text,
  keepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
  tailStart,
  siblings,
  tooltip = false,
  side = "row",
  highlight = null,
}: CutNameProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<RowTooltipPlacement | null>(null);
  // Only the head is clipped, so it is what the tooltip measures.
  const isCut = useCallback(() => {
    const head = ref.current?.querySelector<HTMLElement>(".ui-truncate__head");
    return !!head && headOverflows(head);
  }, []);
  const handlePointerEnter = useCallback(() => {
    if (tooltip !== false && !armed && isCut()) setArmed(true);
  }, [tooltip, armed, isCut]);
  const handleOpenChange = useCallback(
    (next: boolean) => {
      const show = next && isCut();
      // Measured as it opens: the row may have moved or resized since.
      if (show && side === "row" && ref.current) setPlacement(rowTooltipPlacement(ref.current));
      setOpen(show);
    },
    [isCut, side]
  );
  // A keyboard user reaches the name through its menu row: the row taking
  // keyboard focus names a cut name in full too, and losing it hides it again.
  useEffect(() => {
    if (tooltip === false) return undefined;
    const row = ref.current?.closest<HTMLElement>(FOCUS_ROW_SELECTOR);
    if (!row) return undefined;
    trackInputModality();
    const onFocus = () => {
      // A menu also focuses the row under the pointer; hover handles that one.
      if (!isCut() || !keyboardInput) return;
      if (side === "row" && ref.current) setPlacement(rowTooltipPlacement(ref.current));
      setArmed(true);
      setOpen(true);
    };
    const onBlur = () => setOpen(false);
    row.addEventListener("focus", onFocus);
    row.addEventListener("blur", onBlur);
    return () => {
      row.removeEventListener("focus", onFocus);
      row.removeEventListener("blur", onBlur);
    };
  }, [tooltip, isCut, side]);

  const cut =
    tailStart === undefined
      ? splitName(text, keepEnd, undefined, siblings).tail !== ""
      : tailStart > 0 && tailStart < text.length;
  const content = typeof tooltip === "string" ? tooltip : text;
  const shownSide = side === "row" ? (placement?.side ?? "right") : side;
  // Too short to split: the label cuts it at its end if at all, and a plain
  // `title` still names it in full then.
  const plain = <MatchText text={text} match={highlight} />;
  if (!cut) return tooltip === false ? plain : <span title={content}>{plain}</span>;
  const name = (
    <span
      ref={ref}
      className="ui-truncate ui-truncate--middle ui-truncate--fill"
      // The audit reads it: a cut name shows its full text on hover (#6413).
      data-full-text-tooltip={tooltip !== false ? "" : undefined}
      onPointerEnter={tooltip !== false ? handlePointerEnter : undefined}
    >
      <MiddleCutText
        text={text}
        keepEnd={keepEnd}
        tailStart={tailStart}
        siblings={siblings}
        highlight={highlight}
      />
    </span>
  );
  if (!armed) return name;
  return (
    <Tooltip
      content={content}
      side={shownSide}
      // Beside a row, it starts level with the row's top, not centred on it.
      align={shownSide === "left" || shownSide === "right" ? "start" : "center"}
      sideOffset={side === "row" ? placement?.sideOffset : undefined}
      // Beside a row, the pointer moving on to the row's actions closes it (#8234).
      closeOnLeave={side === "row"}
      open={open}
      onOpenChange={handleOpenChange}
    >
      {name}
    </Tooltip>
  );
}

/**
 * A single-line label that ellipsizes when it does not fit and then — only
 * then — reveals the full text in the shared {@link Tooltip} on hover (#4709).
 * An untruncated label shows no tooltip, so short names stay quiet. The full
 * text is always in the DOM, so screen readers never hear the ellipsis.
 *
 * The tooltip is only mounted once a hover has found the text clipped, so a
 * plain label costs no Radix tooltip root (and needs no provider) until then.
 *
 * With `keepEnd`, a string label is cut in its middle instead: the head
 * ellipsizes and the tail stays whole, so `History macro be18cb12` narrows to
 * `History ma…be18cb12` rather than to `History macro be1…`.
 */
export function TruncatedText({
  children,
  tooltip,
  side = "top",
  className,
  "data-testid": testId,
  keepEnd = 0,
  siblings,
  tailStart,
  noTooltip = false,
  highlight = null,
}: TruncatedTextProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  // The label's outer box, whose text the highlight covers (#6840).
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const setPlainRef = useCallback((el: HTMLSpanElement | null) => {
    ref.current = el;
    rootRef.current = el;
  }, []);
  const atTail =
    typeof children === "string" &&
    tailStart !== undefined &&
    tailStart > 0 &&
    tailStart < children.length;
  const fullText = typeof children === "string" ? children : "";
  // A match the middle cut would hide moves the cut to the match's word
  // (#6847), for this text and match only: a new query cuts as usual again.
  const matchKey = highlight ? `${highlight.start}:${highlight.end}:${fullText}` : null;
  const [matchCut, setMatchCut] = useState<{ key: string; tailStart: number } | null>(null);
  const matchTail = matchCut !== null && matchCut.key === matchKey ? matchCut.tailStart : undefined;
  // A match tail too long to leave the head its first character and "…"
  // (#6471) is given up for this text and width: the usual cut, which keeps
  // the name's end, shows instead of a bare stub.
  const [matchRefused, setMatchRefused] = useState<string | null>(null);
  const split = useNameSplit(
    fullText,
    keepEnd,
    matchTail ?? (atTail ? tailStart : undefined),
    siblings
  );
  const parts = typeof children === "string" && (atTail || keepEnd > 0) ? split.parts : null;
  const middle = parts !== null && parts.tail !== "";
  const matchTailText = matchTail !== undefined && middle ? parts.tail : undefined;
  // The match tail is measured like a ladder of tails (#6471, #6861): one that
  // leaves the head no room for "…" (the shorter, empty tail fits instead)
  // falls back to the usual cut.
  const matchTailRoom = useMemo(
    () =>
      matchTailText === undefined
        ? undefined
        : {
            tails: [matchTailText, ""],
            onFit: (index: number) => {
              if (index === 0 || matchKey === null) return;
              setMatchCut(null);
              setMatchRefused(matchKey);
            },
          },
    [matchTailText, matchKey]
  );
  // The tail starts right at the drawn "…" (#6405).
  const closeGap = useCloseEllipsisGap(
    middle ? `${parts.head}|${parts.tail}` : "",
    middle ? (matchTailRoom ?? split.tailRoom) : undefined
  );
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);

  // Re-painted whenever the text or its cut changes: the ranges point into
  // the head and tail text nodes (#6840).
  const highlightStart = highlight?.start;
  const highlightEnd = highlight?.end;
  const headText = parts?.head;
  const tailText = parts?.tail;
  useLayoutEffect(() => {
    if (highlightStart === undefined || highlightEnd === undefined) return undefined;
    const owner = {};
    paintMatch(owner, rootRef.current, { start: highlightStart, end: highlightEnd });
    return () => paintMatch(owner, null, null);
  }, [highlightStart, highlightEnd, headText, tailText, children]);

  // A label resized (the sidebar dragged): cut as usual and measure again, so
  // a wider label gets its usual tail back once the match fits in the head.
  const [widthTick, setWidthTick] = useState(0);
  useEffect(() => {
    const root = rootRef.current;
    if (matchKey === null || !middle || !root || typeof ResizeObserver === "undefined")
      return undefined;
    let width = root.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = root.getBoundingClientRect().width;
      if (Math.abs(next - width) < 1) return;
      width = next;
      setMatchCut(null);
      setMatchRefused(null);
      setWidthTick((t) => t + 1);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [matchKey, middle]);

  // A match in the hidden middle of the cut (#6847): the tail starts at the
  // match's word instead, `Production…Frankfurt datacenter`, so the row shows
  // why it matched.
  useLayoutEffect(() => {
    if (matchKey === null || highlightStart === undefined || highlightEnd === undefined) return;
    if (matchRefused === matchKey) return;
    if (matchTail !== undefined || headText === undefined || !tailText) return;
    const head = ref.current;
    const match = { start: highlightStart, end: highlightEnd };
    if (!head || !matchHiddenInHead(head, match)) return;
    const at = tailStartForMatch(fullText, match);
    if (at !== null && at < headText.length) setMatchCut({ key: matchKey, tailStart: at });
  }, [
    matchKey,
    matchTail,
    matchRefused,
    highlightStart,
    highlightEnd,
    headText,
    tailText,
    fullText,
    widthTick,
  ]);

  const isClipped = useCallback(() => {
    const el = ref.current;
    if (!el) return false;
    // A label clamped to a few lines (#6413) is cut below, not at its side.
    const clamped = el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1;
    return el.scrollWidth > el.clientWidth || clamped;
  }, []);

  const handlePointerEnter = useCallback(() => {
    if (!armed && !noTooltip && isClipped()) setArmed(true);
  }, [armed, noTooltip, isClipped]);

  const handleOpenChange = useCallback(
    (next: boolean) => setOpen(next && isClipped()),
    [isClipped]
  );

  const text = middle ? (
    <span
      ref={rootRef}
      className={["ui-truncate", "ui-truncate--middle", className ?? ""].filter(Boolean).join(" ")}
      data-testid={testId}
      // The audit reads it: a cut label shows its full text on hover (#6413).
      data-full-text-tooltip={noTooltip ? undefined : ""}
      onPointerEnter={handlePointerEnter}
    >
      {/* Only the head is clipped, so it is what the tooltip measures. */}
      <span ref={ref} className="ui-truncate__head">
        {parts.head}
      </span>
      <span className="ui-truncate__tail" data-cut="word" ref={closeGap}>
        {parts.tail}
      </span>
    </span>
  ) : (
    <span
      ref={setPlainRef}
      className={["ui-truncate", className ?? ""].filter(Boolean).join(" ")}
      data-testid={testId}
      // The audit reads it: a cut label shows its full text on hover (#6413).
      data-full-text-tooltip={noTooltip ? undefined : ""}
      onPointerEnter={handlePointerEnter}
    >
      {children}
    </span>
  );

  if (!armed || noTooltip) return text;
  return (
    <Tooltip content={tooltip ?? children} side={side} open={open} onOpenChange={handleOpenChange}>
      {text}
    </Tooltip>
  );
}
