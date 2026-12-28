import type { ReactNode } from "react";

interface ResultsBarProps {
  /** The view controls ({@link ResultsViewField}) and notes about the list. */
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * The bar directly above a network tool's results (#9811): how the results are
 * listed (Order, Show) sits with the results, not in the run form, because it
 * changes the list at once and never the run.
 */
export function ResultsBar({ children, "data-testid": testId }: ResultsBarProps) {
  return (
    <div
      className="network-panel__results-bar"
      role="group"
      aria-label="Results view"
      data-testid={testId}
    >
      {children}
    </div>
  );
}
