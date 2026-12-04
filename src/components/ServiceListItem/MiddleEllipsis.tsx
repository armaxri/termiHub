import { splitForMiddleTruncation } from "@/utils/middleTruncation";

interface MiddleEllipsisProps {
  text: string;
}

/**
 * One line of `text` that loses its middle when it does not fit: the end of an
 * address (its port) and of a machine's name tell more than the middle. The text
 * itself stays whole, for selecting and for a screen reader. It is split like
 * every middle-truncated label (#6388): prose between words, never with a space
 * after the "…", and a short host with its port never cut.
 */
export function MiddleEllipsis({ text }: MiddleEllipsisProps) {
  const { head, tail } = splitForMiddleTruncation(text);
  if (!tail) return <span className="middle-ellipsis">{text}</span>;
  return (
    <span className="middle-ellipsis">
      <span className="middle-ellipsis__head">{head}</span>
      <span className="middle-ellipsis__tail">{tail}</span>
    </span>
  );
}
