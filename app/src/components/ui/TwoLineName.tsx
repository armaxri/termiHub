import React, { useLayoutEffect, useRef, useState } from "react";

import { breakAtJoints } from "@/utils/breakAtJoints";
import {
  minCutHead,
  nameSplitLadder,
  splitNameForMiddleTruncation,
} from "@/utils/middleTruncation";
import { paintMatch, type MatchRange } from "@/utils/textHighlight";
import { textMeasurer } from "@/utils/textMeasure";
import { CutName } from "./TruncatedText";
import "./ui.css";

/** Props for {@link TwoLineName}. */
export interface TwoLineNameProps {
  /** The name. */
  text: string;
  /** Extra class(es) for the label. */
  className?: string;
  /** Test hook for the label. */
  "data-testid"?: string;
  /**
   * Also break after a joint (`- _ . /`, {@link breakAtJoints}), not only
   * between words: an id-like name (`grafana-prod-eu-central-1`) takes two
   * lines at its hyphens instead of being cut on one (#6469).
   */
  joints?: boolean;
  /**
   * Part of the name to highlight, e.g. a filter's match (#6848). Painted with
   * the CSS Custom Highlight API over both lines, so the DOM stays as it is.
   */
  highlight?: MatchRange | null;
}

/**
 * Where a line may start inside `text`: after a run of white space, and with
 * `joints` also right after a joint (`grafana-|prod-|eu`). Ascending.
 */
export function lineStarts(text: string, joints = false): number[] {
  const starts = new Set<number>();
  for (let i = 1; i < text.length; i++) {
    if (/\s/u.test(text[i - 1]) && !/\s/u.test(text[i])) starts.add(i);
  }
  if (joints) {
    let at = 0;
    for (const piece of breakAtJoints(text).slice(0, -1)) {
      at += piece.length;
      starts.add(at);
    }
  }
  return [...starts].sort((a, b) => a - b);
}

/**
 * Where the second line of `text` starts in a label `room` px wide: after the
 * most whole words (with `joints`, segments) that fit on the first, or `-1`
 * when all of it fits on one line, or not even its first word does (then it
 * is cut on one line).
 */
export function secondLineStart(
  el: HTMLElement,
  text: string,
  room: number,
  joints = false
): number {
  const width = textMeasurer(el);
  const full = width(text);
  // jsdom measures nothing: one line.
  if (room <= 0 || full === 0 || full <= room + 0.5) return -1;
  let start = -1;
  for (const i of lineStarts(text, joints)) {
    if (width(text.slice(0, i).trimEnd()) > room + 0.5) break;
    start = i;
  }
  return start;
}

/**
 * Where the tail of a second line that does not fit starts (#6439): the most
 * whole words at its end that leave room for its first word and the "…", so
 * a narrow line reads `the Frankfurt…rack`, never `the…datacenter rac`.
 * `undefined` when the line fits, or has no word to keep.
 */
export function secondLineTail(
  el: HTMLElement,
  line: string,
  room: number,
  joints = false
): number | undefined {
  const width = textMeasurer(el);
  const full = width(line);
  if (full === 0 || full <= room + 0.5) return undefined;
  const starts = lineStarts(line, joints);
  // One unbreakable run: the shared word-aware cut takes it (CutName).
  if (starts.length === 0) return undefined;
  const headRoom = width(`${line.slice(0, starts[0]).trimEnd()}\u2026`);
  let start: number | undefined;
  for (let k = starts.length - 1; k >= 0; k--) {
    const i = starts[k];
    if (width(line.slice(i)) + headRoom > room + 0.5) break;
    start = i;
  }
  return start;
}

/** The fewest characters a shortened one-line tail keeps (#7884): `…wall`, never `…ll`. */
export const MIN_ONE_LINE_TAIL_CHARS = 3;

/**
 * Where the tail of a name cut on one line starts when its usual tail leaves
 * the head no room for a readable start and "…" (#7884): a label too narrow
 * for the first word drew `Rfirewall`, the head squeezed to a clipped `R`
 * with no "…". The tail then gives way to the most characters of its last
 * word that leave room for {@link minCutHead} (`Rasp…wall`), and with fewer
 * than {@link MIN_ONE_LINE_TAIL_CHARS} left the name is cut at its end
 * (`text.length`: `Raspberry…`). `undefined` when the name fits, or its
 * shortest usual tail leaves the head room: the shared cut takes it.
 */
export function oneLineTail(el: HTMLElement, text: string, room: number): number | undefined {
  const width = textMeasurer(el);
  const full = width(text);
  if (room <= 0 || full === 0 || full <= room + 0.5) return undefined;
  const ladder = nameSplitLadder(text, splitNameForMiddleTruncation(text));
  const shortest = ladder[ladder.length - 1];
  const headRoom = width(minCutHead(text));
  if (shortest.tail === "" || headRoom + width(shortest.tail) <= room + 0.5) return undefined;
  // Only the last word gives way, from its start on: never a tail that
  // starts with a space or inside a surrogate pair.
  const lastWord = text.search(/\S+$/u);
  if (lastWord < 0) return text.length;
  for (let i = lastWord; i <= text.length - MIN_ONE_LINE_TAIL_CHARS; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    const tail = text.slice(i);
    if (Array.from(tail).length < MIN_ONE_LINE_TAIL_CHARS) break;
    if (headRoom + width(tail) <= room + 0.5) return i;
  }
  return text.length;
}

/**
 * A name that may take two lines (an agent's in a narrow sidebar, #6439): the
 * words that fit stay whole on the first line, the rest goes to the second and
 * only that line is cut, in its middle ({@link CutName}) — never a first line
 * cut as well (`Edge gateway in…` over `datacenter rack`). A name with no
 * room for its first word is cut in its middle on one line, its tail shortened
so the head keeps a readable start and "…" ({@link oneLineTail}, #7884), or
at its end when no tail fits. The whole name is
 * the label's text; the caller names it on hover. With `joints` it also
 * breaks after `- _ . /` (a service's name, #6469).
 */
export function TwoLineName({
  text,
  className,
  "data-testid": testId,
  joints = false,
  highlight = null,
}: TwoLineNameProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [split, setSplit] = useState(-1);
  const [tailStart, setTailStart] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The label is as wide as the whole name allows (its hidden copy), so
    // where the name breaks never changes the room it is measured in.
    const measure = () => {
      const next = secondLineStart(el, text, el.clientWidth, joints);
      setSplit((prev) => (prev === next ? prev : next));
      setTailStart(
        next < 0
          ? oneLineTail(el, text, el.clientWidth)
          : secondLineTail(el, text.slice(next), el.clientWidth, joints)
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts?.ready?.then(measure);
    return () => observer.disconnect();
  }, [text, joints]);

  // Re-painted whenever the lines or their cut change: the ranges point into
  // their text nodes, which together hold the whole name (#6848).
  const highlightStart = highlight?.start;
  const highlightEnd = highlight?.end;
  useLayoutEffect(() => {
    if (highlightStart === undefined || highlightEnd === undefined) return undefined;
    const owner = {};
    paintMatch(owner, ref.current, { start: highlightStart, end: highlightEnd });
    return () => paintMatch(owner, null, null);
  }, [highlightStart, highlightEnd, text, split, tailStart]);

  const classes = ["ui-two-lines", className ?? ""].filter(Boolean).join(" ");
  return (
    <span ref={ref} className={classes} data-full={text} data-testid={testId}>
      {split < 0 && tailStart !== undefined && tailStart >= text.length ? (
        // No readable tail fits beside the head: cut at the end, with its "…".
        <span className="ui-two-lines__line ui-two-lines__line--end-cut">{text}</span>
      ) : split < 0 ? (
        <span className="ui-two-lines__line">
          <CutName text={text} tailStart={tailStart} />
        </span>
      ) : (
        <>
          <span className="ui-two-lines__line">{text.slice(0, split)}</span>
          <span className="ui-two-lines__line">
            <CutName text={text.slice(split)} tailStart={tailStart} />
          </span>
        </>
      )}
    </span>
  );
}
