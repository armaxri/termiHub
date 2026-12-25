import { MatchText } from "@/components/ui";
import type { MatchRange, SearchHit } from "@/utils/searchHighlight";
import { TreeLabel } from "./TreeRow";

/** Props of {@link TreeMatchLabel}. */
export interface TreeMatchLabelProps {
  /** The row's name. */
  name: string;
  /** The names shown beside it, for the name's sibling-aware cut (#6461). */
  siblings?: readonly string[];
  /** The part of the name a search matched. */
  nameMatch?: MatchRange | null;
  /**
   * The muted second line under the name: the row's own description, or, while
   * a search runs, the text the search matched when it was not the name (a
   * host, a serial port path, a tag). Omitted: the name alone, on one line.
   */
  line?: string | null;
  /** The part of `line` the search matched. */
  lineMatch?: MatchRange | null;
  /**
   * Never cut the name in its middle: a short fixed name (a tool's) whose
   * accessible name must stay whole. Its match is marked with `MatchText`.
   */
  uncut?: boolean;
  /** Test hook of the name. */
  testId?: string;
  /** Test hook of the second line. */
  lineTestId?: string;
}

/**
 * The name of a sidebar row and why it matched a search (#6840, #8570): the
 * matched part of its name highlighted, and the muted line under it with its
 * matched part. Connections, Remote agents and every flat list
 * (`TreeListRow`) draw it, so a hit reads the same in every view. The row
 * button sets `described` when there is a `line`, so it grows to two lines.
 */
export function TreeMatchLabel({
  name,
  siblings,
  nameMatch = null,
  line,
  lineMatch = null,
  uncut = false,
  testId,
  lineTestId,
}: TreeMatchLabelProps) {
  const label = uncut ? (
    <span className="connection-tree__label" data-testid={testId}>
      <MatchText text={name} match={nameMatch} />
    </span>
  ) : (
    <TreeLabel siblings={siblings} testId={testId} highlight={nameMatch}>
      {name}
    </TreeLabel>
  );
  if (!line) return label;
  return (
    <span className="connection-tree__text">
      {label}
      <span className="connection-tree__description" data-testid={lineTestId}>
        <MatchText text={line} match={lineMatch} />
      </span>
    </span>
  );
}

/** The {@link TreeMatchLabel} props of a {@link SearchHit} over a row's own description. */
export function searchHitLabelProps(
  hit: SearchHit,
  description?: string | null
): Pick<TreeMatchLabelProps, "nameMatch" | "line" | "lineMatch"> {
  if (hit.line) return { nameMatch: null, line: hit.line.text, lineMatch: hit.line.match };
  return { nameMatch: hit.nameMatch, line: description || null, lineMatch: null };
}
