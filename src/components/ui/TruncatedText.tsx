import React, { useCallback, useRef, useState } from "react";
import { Tooltip } from "./Tooltip";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  splitNameForMiddleTruncation,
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
   * Never show the hover tooltip: the caller already names the text in full,
   * e.g. a tree row's native `title` (#6413), so two tooltips never stack.
   */
  noTooltip?: boolean;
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
}: {
  text: string;
  keepEnd?: number;
  /** Where the tail starts, when the caller measured it (#6439). */
  tailStart?: number;
}): React.ReactElement {
  const { head, tail } =
    tailStart === undefined
      ? splitNameForMiddleTruncation(text, keepEnd)
      : { head: text.slice(0, tailStart), tail: text.slice(tailStart) };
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
}

/**
 * A name inside a label that clips itself and names it in full on hover (a
 * dialog row, a menu item, a file list, #6439): cut in its middle, never at
 * its end (#6413). The label keeps its own class, box and `title`; this is
 * its content. A name too short to split renders as plain text.
 */
export function CutName({
  text,
  keepEnd = MIDDLE_TRUNCATION_TAIL_CHARS,
  tailStart,
}: CutNameProps): React.ReactElement {
  const cut =
    tailStart === undefined
      ? splitNameForMiddleTruncation(text, keepEnd).tail !== ""
      : tailStart > 0 && tailStart < text.length;
  if (!cut) return <>{text}</>;
  return (
    <span className="ui-truncate ui-truncate--middle ui-truncate--fill">
      <MiddleCutText text={text} keepEnd={keepEnd} tailStart={tailStart} />
    </span>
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
  noTooltip = false,
}: TruncatedTextProps): React.ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const parts =
    keepEnd > 0 && typeof children === "string"
      ? splitNameForMiddleTruncation(children, keepEnd)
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
