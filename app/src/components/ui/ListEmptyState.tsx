import React from "react";
import { EmptyState } from "./EmptyState";

/** Props for {@link ListEmptyState}. */
export interface ListEmptyStateProps {
  /** "No <things> yet", without a final period. */
  title: string;
  /**
   * One plain sentence on the next step: what an entry does and the add action
   * that makes one, named as the page's own button ("Use Add rule to …"), or how
   * entries get here when they are added elsewhere.
   */
  hint?: React.ReactNode;
  /** An optional button under the text, when the add action is not on the page. */
  action?: React.ReactNode;
  /** Extra class for layout tweaks at the call site. */
  className?: string;
  /** Test hook for the wrapper. */
  "data-testid"?: string;
}

/**
 * The one empty list of Settings and the connection editor (#9990): the panel
 * look, the title "No <things> yet" and an optional next-step line. It is the
 * panel counterpart of `SidebarEmptyState`; loading placeholders and searches
 * with no matches stay plain {@link EmptyState}s. The rules are written up in
 * `docs/copy-style.md` ("Empty lists in Settings and editors") and checked by
 * `listEmptyStateGuard.test.ts`.
 */
export function ListEmptyState({
  title,
  hint,
  action,
  className,
  "data-testid": dataTestId,
}: ListEmptyStateProps): React.ReactElement {
  return (
    <EmptyState
      variant="panel"
      title={title}
      description={hint}
      action={action}
      className={className}
      data-testid={dataTestId}
    />
  );
}
