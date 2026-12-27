import { Button } from "@/components/ui";
import "./SelectionCountLine.css";

/** Props for {@link SelectionCountLine}. */
export interface SelectionCountLineProps {
  /** How many rows are selected (more than one). */
  count: number;
  /** Clear the selection. */
  onClear: () => void;
  /** What the rows are, for the Clear button's accessible name ("connections", "items"). */
  noun?: string;
  /**
   * Test hook prefix: the line is `<prefix>-count`, its Clear button
   * `<prefix>-clear`.
   */
  testIdPrefix?: string;
  /**
   * The line stands inside a roving `role="tree"` (#9354), which owns only its
   * tree items: it is then hidden from assistive tech and its Clear is
   * pointer-only. The rows' `aria-selected` says what is selected, and Escape
   * on a row clears it. The look stays the same. Default `false`.
   */
  inTree?: boolean;
}

/**
 * The slim "3 selected · Clear" line shown while a list holds a
 * multi-selection (#6838): the Connections tree and the file lists (#7911),
 * so the user can see what a bulk action will act on. A polite live region,
 * so a screen reader hears the count change; inside a tree it is hidden
 * instead ({@link SelectionCountLineProps.inTree}).
 */
export function SelectionCountLine({
  count,
  onClear,
  noun = "connections",
  testIdPrefix = "connection-selection",
  inTree = false,
}: SelectionCountLineProps) {
  return (
    <div
      className="connection-list__selection"
      role={inTree ? undefined : "status"}
      aria-live={inTree ? undefined : "polite"}
      aria-hidden={inTree || undefined}
      data-testid={`${testIdPrefix}-count`}
    >
      <span>{count} selected</span>
      <span aria-hidden="true">·</span>
      <Button
        variant="link"
        size="xs"
        onClick={onClear}
        tabIndex={inTree ? -1 : undefined}
        data-testid={`${testIdPrefix}-clear`}
        aria-label={`Clear selection of ${count} ${noun}`}
      >
        Clear
      </Button>
    </div>
  );
}
