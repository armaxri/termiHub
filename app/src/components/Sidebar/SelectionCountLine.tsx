import { Button } from "@/components/ui";

/** Props for {@link SelectionCountLine}. */
export interface SelectionCountLineProps {
  /** How many rows are selected (more than one). */
  count: number;
  /** Clear the selection. */
  onClear: () => void;
}

/**
 * The slim "3 selected · Clear" line shown while the Connections tree holds a
 * multi-selection (#6838), so the user can see what a bulk action will act on.
 * A polite live region, so a screen reader hears the count change.
 */
export function SelectionCountLine({ count, onClear }: SelectionCountLineProps) {
  return (
    <div
      className="connection-list__selection"
      role="status"
      aria-live="polite"
      data-testid="connection-selection-count"
    >
      <span>{count} selected</span>
      <span aria-hidden="true">·</span>
      <Button
        variant="link"
        size="xs"
        onClick={onClear}
        data-testid="connection-selection-clear"
        aria-label={`Clear selection of ${count} connections`}
      >
        Clear
      </Button>
    </div>
  );
}
