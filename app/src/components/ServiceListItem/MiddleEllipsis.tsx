import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import { splitForMiddleTruncation } from "@/utils/middleTruncation";

interface MiddleEllipsisProps {
  text: string;
  /**
   * The caller's own tooltip shows the whole text: no native `title` then,
   * so two tooltips never stack. Otherwise a cut text is its own `title`
   * (#6413).
   */
  fullTextTooltip?: boolean;
}

/**
 * One line of `text` that loses its middle when it does not fit: the end of an
 * address (its port) and of a machine's name tell more than the middle. The text
 * itself stays whole, for selecting and for a screen reader. It is split like
 * every middle-truncated label (#6388): prose between words, never with a space
 * after the "…", and a short host with its port never cut. The tail starts
 * right at the drawn "…" (#6405).
 */
export function MiddleEllipsis({ text, fullTextTooltip = false }: MiddleEllipsisProps) {
  const closeGap = useCloseEllipsisGap(text);
  const { head, tail, wholeHead } = splitForMiddleTruncation(text);
  if (!tail) return <span className="middle-ellipsis">{text}</span>;
  return (
    <span
      className={`middle-ellipsis${wholeHead ? " middle-ellipsis--whole-head" : ""}`}
      title={fullTextTooltip ? undefined : text}
      data-full-text-tooltip={fullTextTooltip ? "" : undefined}
    >
      <span className="middle-ellipsis__head">{head}</span>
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
}
