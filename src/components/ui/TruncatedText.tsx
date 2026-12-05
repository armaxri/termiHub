import React, { useCallback, useRef, useState } from "react";
import { Tooltip } from "./Tooltip";
import {
  rowTooltipPlacement,
  type RowTooltipPlacement,
  type TooltipSide,
} from "./rowTooltipPlacement";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  splitNameAmongSiblings,
  splitNameForMiddleTruncation,
  type MiddleTruncationParts,
} from "@/utils/middleTruncation";
import "./ui.css";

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
   * Never show the hover tooltip: the caller already names the text in full,
   * e.g. a tree row's native `title` (#6413), so two tooltips never stack.
   */
  noTooltip?: boolean;
}

/**
 * How a name is split: at the caller's measured `tailStart`, among its
 * `siblings` (#6452), or on its own.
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
    ? splitNameAmongSiblings(text, siblings, keepEnd)
    : splitNameForMiddleTruncation(text, keepEnd);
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
}): React.ReactElement {
  const { head, tail } = splitName(text, keepEnd, tailStart, siblings);
  // The tail starts right at the drawn "…" (#6405).
  const closeGap = useCloseEllipsisGap(tail ? `${head}|${tail}` : "");
  if (!tail) return <>{text}</>;
  return (
    <>
      <span className="ui-truncate__head">{head}</span>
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
}

/**
 * A name inside a label that clips itself and names it in full on hover (a
 * dialog row, a menu item, a file list, #6439): cut in its middle, never at
 * its end (#6413). The label keeps its own class and box; this is its
 * content. With `tooltip` it names itself in full in the shared tooltip, so
 * the label needs no `title` (#6462). A name too short to split renders as plain text.
 */
export function CutName({
  text,
  keepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
  tailStart,
  siblings,
  tooltip = false,
  side = "row",
}: CutNameProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<RowTooltipPlacement | null>(null);
  // Only the head is clipped, so it is what the tooltip measures.
  const isCut = useCallback(() => {
    const head = ref.current?.querySelector<HTMLElement>(".ui-truncate__head");
    return !!head && head.scrollWidth > head.clientWidth;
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

  const cut =
    tailStart === undefined
      ? splitName(text, keepEnd, undefined, siblings).tail !== ""
      : tailStart > 0 && tailStart < text.length;
  const content = typeof tooltip === "string" ? tooltip : text;
  const shownSide = side === "row" ? (placement?.side ?? "right") : side;
  // Too short to split: the label cuts it at its end if at all, and a plain
  // `title` still names it in full then.
  if (!cut) return tooltip === false ? <>{text}</> : <span title={content}>{text}</span>;
  const name = (
    <span
      ref={ref}
      className="ui-truncate ui-truncate--middle ui-truncate--fill"
      // The audit reads it: a cut name shows its full text on hover (#6413).
      data-full-text-tooltip={tooltip !== false ? "" : undefined}
      onPointerEnter={tooltip !== false ? handlePointerEnter : undefined}
    >
      <MiddleCutText text={text} keepEnd={keepEnd} tailStart={tailStart} siblings={siblings} />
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
  noTooltip = false,
}: TruncatedTextProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const parts =
    keepEnd > 0 && typeof children === "string"
      ? splitName(children, keepEnd, undefined, siblings)
      : null;
  const middle = parts !== null && parts.tail !== "";
  // The tail starts right at the drawn "…" (#6405).
  const closeGap = useCloseEllipsisGap(middle ? `${parts.head}|${parts.tail}` : "");
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);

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
      ref={ref}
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
