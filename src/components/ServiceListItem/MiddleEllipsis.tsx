import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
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
 */
export function MiddleEllipsis({ text }: MiddleEllipsisProps) {
  const closeGap = useCloseEllipsisGap(text);
  const { head, tail, wholeHead } = splitForMiddleTruncation(text);
  if (!tail) return <span className="middle-ellipsis">{text}</span>;
  return (
    <span className={`middle-ellipsis${wholeHead ? " middle-ellipsis--whole-head" : ""}`}>
      <span className="middle-ellipsis__head">{head}</span>
      <span className="middle-ellipsis__tail" ref={closeGap}>
        {tail}
      </span>
    </span>
  );
}
