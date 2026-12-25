import type { MatchRange } from "@/utils/searchHighlight";
import "./MatchText.css";

/** Props of {@link MatchText}. */
export interface MatchTextProps {
  /** The whole text. */
  text: string;
  /** The part a search matched (`findMatchRange`); `null` shows the plain text. */
  match: MatchRange | null;
}

/**
 * `text` with the part a search matched marked (#6840, #8570): the one match
 * highlight of every search, the same look as a row name's match (painted with
 * `::highlight(tree-filter-match)`, which shares its rule). For text whose DOM
 * may change; a cut name uses `TruncatedText`'s or `CutName`'s `highlight`
 * instead, which mark a name too short to cut with this.
 */
export function MatchText({ text, match }: MatchTextProps) {
  if (!match) return <>{text}</>;
  return (
    <>
      {text.slice(0, match.start)}
      <mark className="search-match">{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  );
}
