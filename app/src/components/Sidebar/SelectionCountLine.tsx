import { useEffect, useRef, useState } from "react";
import { focusRovingRowIn, rovingRowScopeOf } from "@/services/focusRecovery";
import { Button, LiveRegion } from "@/components/ui";
import "./SelectionCountLine.css";

/** What the announcement says once a multi-selection goes back to one row or none. */
export const SELECTION_CLEARED_MESSAGE = "Selection cleared";

/** Props for {@link SelectionCountLine}. */
export interface SelectionCountLineProps {
  /**
   * How many rows are selected. The visible line shows only above one; render
   * the component at every count so its announcement region stays mounted.
   */
  count: number;
  /**
   * Clear the selection. Focus then goes to the list's roving row, the row
   * the user was last on (#10019), since the line and its Clear go away.
   */
  onClear: () => void;
  /**
   * What the rows are ("connections", "items"), for the announcement ("3
   * connections selected") and the Clear button's accessible name.
   */
  noun?: string;
  /**
   * Test hook prefix: the line is `<prefix>-count`, its Clear button
   * `<prefix>-clear`, the announcement region `<prefix>-announcement`.
   */
  testIdPrefix?: string;
  /**
   * The line stands inside a roving `role="tree"` (#9354), which owns only its
   * tree items: it is then hidden from assistive tech, has no announcement
   * region, and its Clear is pointer-only (not a Tab stop, the one exception
   * in the design system's multi-select rules). The rows' `aria-selected` says what
   * is selected, and Escape on a row clears it. The look stays the same.
   * Default `false`.
   */
  inTree?: boolean;
  /**
   * Whether the visible line shows here. Off, only the announcement region
   * stays: for a list that draws its line inside its tree, under the header
   * of the group the selection is in (Services, #9818), with `inTree`.
   * Default `true`.
   */
  line?: boolean;
}

/**
 * The slim "3 selected · Clear" line shown while a list holds a
 * multi-selection (#6838): the Connections, Automations, Workspaces and
 * Services lists and the file lists (#7911), so the user can see what a bulk
 * action will act on. Every list renders it above its rows (#10047), under the
 * section, group or column header.
 *
 * Screen readers hear the count through a visually hidden live region
 * ({@link LiveRegion}) that is mounted at every count and only changes its
 * text (#9722): many screen readers, VoiceOver in WKWebView among them, skip a
 * region inserted together with its text, so the first "2 … selected" and the
 * clear would go unheard. The visible line itself is no live region, so the
 * Clear button is never read out with the count. Inside a tree nothing is
 * announced ({@link SelectionCountLineProps.inTree}).
 *
 * Clear removes the line and the focused button with it, so focus moves to
 * the list's roving row (#10019) through the shared focus-recovery helpers
 * ({@link focusRovingRowIn}) instead of falling to the activity bar.
 */
export function SelectionCountLine({
  count,
  onClear,
  noun = "connections",
  testIdPrefix = "connection-selection",
  inTree = false,
  line = true,
}: SelectionCountLineProps) {
  const multi = count > 1;
  // Whether a multi-selection was ever shown, so going back to one row or none
  // says "Selection cleared" instead of nothing (adjusted during render).
  const [wasMulti, setWasMulti] = useState(multi);
  if (multi && !wasMulti) setWasMulti(true);

  // The list a Clear came from, found before the line goes, so focus can
  // return to its roving row once the cleared selection has rendered.
  const clearedFrom = useRef<Element | null>(null);
  useEffect(() => {
    if (multi || !clearedFrom.current) return;
    const scope = clearedFrom.current;
    clearedFrom.current = null;
    focusRovingRowIn(scope);
  }, [multi]);

  const handleClear = (e: React.MouseEvent<HTMLElement>) => {
    clearedFrom.current = rovingRowScopeOf(e.currentTarget);
    onClear();
  };

  const announcement = multi
    ? `${count} ${noun} selected`
    : wasMulti
      ? SELECTION_CLEARED_MESSAGE
      : "";

  return (
    <>
      {!inTree && (
        <LiveRegion message={announcement} data-testid={`${testIdPrefix}-announcement`} />
      )}
      {multi && line && (
        <div
          className="connection-list__selection"
          aria-hidden={inTree || undefined}
          data-testid={`${testIdPrefix}-count`}
        >
          <span>{count} selected</span>
          <span aria-hidden="true">·</span>
          <Button
            variant="link"
            size="xs"
            onClick={handleClear}
            tabIndex={inTree ? -1 : undefined}
            data-testid={`${testIdPrefix}-clear`}
            aria-label={`Clear selection of ${count} ${noun}`}
          >
            Clear
          </Button>
        </div>
      )}
    </>
  );
}
