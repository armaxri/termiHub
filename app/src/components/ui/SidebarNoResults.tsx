import type React from "react";
import { t, tf } from "@/i18n/catalog";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";

/** Props for {@link SidebarNoResults}. */
export interface SidebarNoResultsProps {
  /** What the list holds, plural and lowercase ("connections"). */
  things: string;
  /** The query that matched nothing. */
  query: string;
  /** Clears the search (and any other narrowing the list applies). */
  onClear: () => void;
  /** Optional second line, e.g. what the search looks at. */
  description?: React.ReactNode;
  /** Extra class for layout tweaks at the call site. */
  className?: string;
  /** Test hook of the wrapper. */
  "data-testid"?: string;
  /** Test hook of the Clear search button. */
  clearTestId?: string;
}

/**
 * The one no-results state of a sidebar list (#7904): the search hides every
 * item. It reads `No <things> match “<query>”.` and offers Clear search, the
 * same in every list. First use (no items at all) is `SidebarEmptyState`.
 */
export function SidebarNoResults({
  things,
  query,
  onClear,
  description,
  className,
  "data-testid": testId,
  clearTestId,
}: SidebarNoResultsProps): React.ReactElement {
  return (
    <EmptyState
      title={tf("sidebar.noResults", { things, query: query.trim() })}
      description={description}
      action={
        <Button variant="secondary" size="sm" onClick={onClear} data-testid={clearTestId}>
          {t("sidebar.search.clear")}
        </Button>
      }
      className={className}
      data-testid={testId}
    />
  );
}
