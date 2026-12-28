import { useCallback, useRef, useState } from "react";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import { headOverflows } from "@/utils/ellipsisGap";
import { splitForMiddleTruncation } from "@/utils/middleTruncation";

interface MiddleEllipsisProps {
  text: string;
}

/**
 * One line of `text` that loses its middle when it does not fit: the end of an
 * address (its port) and of a machine's name tell more than the middle. The text
 * itself stays whole, for selecting and for a screen reader. It is split like
 * every middle-truncated label (#6388): prose between words, never with a space
 * after the "…", and a short host with its port never cut. The tail starts
 * right at the drawn "…" (#6405).
 *
 * A cut text names itself in full in the shared {@link Tooltip} (#9821), as
 * every cut label does, never in a native `title`: the tooltip is mounted on
 * the first hover that finds the head cut, and opens only while it is, so a
 * wrapper never needs a `title` of its own and two tooltips never stack.
 */
export function MiddleEllipsis({ text }: MiddleEllipsisProps) {
  const closeGap = useCloseEllipsisGap(text);
  const { head, tail, wholeHead } = splitForMiddleTruncation(text);
  const headRef = useRef<HTMLSpanElement | null>(null);
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  // Only the head is clipped, so it is what the tooltip measures.
  const isCut = useCallback(() => !!headRef.current && headOverflows(headRef.current), []);
  const handlePointerEnter = useCallback(() => {
    if (!armed && isCut()) setArmed(true);
  }, [armed, isCut]);
  const handleOpenChange = useCallback((next: boolean) => setOpen(next && isCut()), [isCut]);
  if (!tail) return <span className="middle-ellipsis">{text}</span>;
  const label = (
    <span
      className={`middle-ellipsis${wholeHead ? " middle-ellipsis--whole-head" : ""}`}
      // The audit reads it: a cut text shows its full text on hover (#6413).
      data-full-text-tooltip=""
      onPointerEnter={handlePointerEnter}
    >
      <span ref={headRef} className="middle-ellipsis__head">
        {head}
      </span>
      <span
        className="middle-ellipsis__tail"
        // A name is cut at a word's end (#6413); a whole-head scheme is not cut.
        data-cut={wholeHead ? undefined : "word"}
        ref={closeGap}
      >
        {tail}
      </span>
    </span>
  );
  if (!armed) return label;
  return (
    <Tooltip content={text} open={open} onOpenChange={handleOpenChange}>
      {label}
    </Tooltip>
  );
}
