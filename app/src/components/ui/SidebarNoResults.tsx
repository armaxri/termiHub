import type React from "react";
import { t, tf } from "@/i18n/catalog";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { TruncatedText } from "./TruncatedText";
import "./SidebarSearch.css";

/** Props for {@link SidebarNoResults}. */
export interface SidebarNoResultsProps {
  /** What the list holds, plural and lowercase ("connections"). */
  things: string;
  /** The query that matched nothing. */
  query: string;
  /** Clears the search (and any other narrowing the list applies). */
  onClear: () => void;
  /** Test hook of the wrapper. */
  "data-testid"?: string;
  /** Test hook of the Clear search button. */
  clearTestId?: string;
  /**
   * A view's own ways on, shown before Clear search (#8467): the Connections
   * search offers a quick connect and a new connection to a host it has not
   * saved. Other views pass nothing and keep the plain state.
   */
  actions?: React.ReactNode;
}

/**
 * The one no-results state of a sidebar list (#7904, #8175): the search hides
 * every item. It reads `No <things> match “<query>”.` and offers Clear search,
 * the same in every list. The quoted query stays on one line: whole when it
 * fits, else cut in its middle by the shared middle cut, never wrapped or cut
 * at its end. Rendered by `SidebarSearch` (its `nothingMatches`), right
 * under the field, so it sits in the same place in every view, and by the Log
 * Viewer when its search hides every entry (#8574), so that search reads the
 * same. First use (no items at all) is `SidebarEmptyState`.
 */
export function SidebarNoResults({
  things,
  query,
  onClear,
  "data-testid": testId,
  clearTestId,
  actions,
}: SidebarNoResultsProps): React.ReactElement {
  const [open, close] = t("sidebar.noResults.query").split("{query}");
  return (
    <EmptyState
      announce
      title={
        <>
          {tf("sidebar.noResults", { things })}{" "}
          <span className="sidebar-no-results__query" data-testid="sidebar-no-results-query">
            {open}
            <TruncatedText keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}>{query.trim()}</TruncatedText>
            {close}
          </span>
        </>
      }
      action={
        <>
          {actions}
          <Button variant="secondary" size="sm" onClick={onClear} data-testid={clearTestId}>
            {t("sidebar.search.clear")}
          </Button>
        </>
      }
      className="sidebar-no-results"
      data-testid={testId}
    />
  );
}
