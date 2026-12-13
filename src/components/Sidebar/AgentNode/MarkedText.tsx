import type { MatchRange } from "@/utils/textHighlight";

/** Props of {@link MarkedText}. */
interface MarkedTextProps {
  text: string;
  match: MatchRange | null;
}

/**
 * `text` with its `match` wrapped in a `<mark>` (#6848), the way a saved row's
 * description shows its match (#6840); the plain text without one.
 */
export function MarkedText({ text, match }: MarkedTextProps) {
  if (!match) return <>{text}</>;
  return (
    <>
      {text.slice(0, match.start)}
      <mark className="connection-tree__match">{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  );
}
