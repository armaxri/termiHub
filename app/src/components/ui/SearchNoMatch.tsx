import type React from "react";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";

/** Props of {@link SearchNoMatch}. */
export interface SearchNoMatchProps {
  /** What the search found: "No results match “x”". */
  title: React.ReactNode;
  /** The hint under it, when there is one. */
  description?: React.ReactNode;
  /**
   * The ways on, best first; each leads to a screen that lists something for
   * the search. Nothing when there is none.
   */
  children?: React.ReactNode;
  /** Empty the search; shows "Clear search" last. Left out while nothing is typed. */
  onClear?: () => void;
  /** Test hook of the Clear search button. */
  clearTestId?: string;
  /** Extra class for the call site's spacing. */
  className?: string;
  /** Test hook of the wrapper. */
  "data-testid"?: string;
}

/**
 * The one no-results state of the command palette and the Settings search
 * (#10101): the title, the hint, the ways on, then a quiet "Clear search"
 * link last. Silent for a screen reader: each search announces the same line
 * itself (#9230).
 */
export function SearchNoMatch({
  title,
  description,
  children,
  onClear,
  clearTestId,
  className,
  "data-testid": testId,
}: SearchNoMatchProps): React.ReactElement {
  const hasWaysOn = children != null && children !== false;
  return (
    <EmptyState
      title={title}
      description={description}
      action={
        hasWaysOn || onClear ? (
          <>
            {children}
            {onClear && (
              <Button variant="link" size="sm" onClick={onClear} data-testid={clearTestId}>
                Clear search
              </Button>
            )}
          </>
        ) : undefined
      }
      className={["search-no-match", className].filter(Boolean).join(" ")}
      data-testid={testId}
    />
  );
}
