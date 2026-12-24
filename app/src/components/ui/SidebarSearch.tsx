import { forwardRef } from "react";
import type React from "react";
import { t, tf } from "@/i18n/catalog";
import { SearchInput } from "./SearchInput";
import { SidebarNoResults } from "./SidebarNoResults";
import "./SidebarSearch.css";

/** Props for {@link SidebarSearch}. */
export interface SidebarSearchProps {
  /** What the list holds, plural and lowercase ("connections"): "Search <things>". */
  things: string;
  /** Current query (controlled). */
  value: string;
  /** Called with the new query on every keystroke and on Clear search. */
  onValueChange: (value: string) => void;
  /**
   * Whether the list has items. The search shows whenever it does, and never
   * over an empty list (#6476).
   */
  hasItems: boolean;
  /**
   * Optional match count beside the field ("3 matches"); `null` while nothing
   * is searched. Announced politely, so typing is not interrupted.
   */
  matchCount?: string | null;
  /**
   * The search hides every item (#8175). The one no-results block then shows
   * right under the field, in the same place in every view, and the match
   * count gives way to it (the block says it). The view hides each section the
   * search filtered to zero and renders no no-results line of its own.
   */
  nothingMatches?: boolean;
  /**
   * Clear search of the no-results block. Defaults to clearing the query; pass
   * it when the list applies other narrowing to lift too.
   */
  onClearSearch?: () => void;
  /** A view's own actions in the no-results block, before Clear search (#8467). */
  noResultsActions?: React.ReactNode;
  /** `data-testid` of the no-results block. */
  noResultsTestId?: string;
  /** `data-testid` of the no-results block's Clear search button. */
  noResultsClearTestId?: string;
  /** Keys typed in the field (e.g. ArrowDown into the list). */
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  /** `data-testid` of the field. */
  "data-testid"?: string;
  /** `data-testid` of the clear button. */
  clearTestId?: string;
  /** `data-testid` of the match count. */
  countTestId?: string;
}

/**
 * The one sidebar search (#7904): the second part of every sidebar view's
 * header, under its `SidebarToolbar` and above its content. It owns the
 * wording ("Search <things>", "Clear search"), the optional match count, the
 * one no-results block under the field (#8175) and the rule that it shows
 * whenever the list has items, so the views cannot drift. See `docs/design-system.md` ("Sidebars and lists").
 */
export const SidebarSearch = forwardRef<HTMLInputElement, SidebarSearchProps>(
  function SidebarSearch(
    {
      things,
      value,
      onValueChange,
      hasItems,
      matchCount,
      nothingMatches = false,
      onClearSearch,
      noResultsActions,
      noResultsTestId,
      noResultsClearTestId,
      onKeyDown,
      "data-testid": testId,
      clearTestId,
      countTestId,
    },
    ref
  ) {
    if (!hasItems) return null;
    const label = tf("sidebar.search.placeholder", { things });
    return (
      <>
        <div className="sidebar-search">
          <SearchInput
            ref={ref}
            value={value}
            onValueChange={onValueChange}
            onKeyDown={onKeyDown}
            placeholder={label}
            aria-label={label}
            clearLabel={t("sidebar.search.clear")}
            clearTestId={clearTestId}
            data-testid={testId}
          />
          {matchCount !== undefined && (
            // Always mounted, so the first count is announced too (#6840).
            <span
              className="sidebar-search__count"
              role="status"
              aria-live="polite"
              data-testid={countTestId}
            >
              {nothingMatches ? "" : (matchCount ?? "")}
            </span>
          )}
        </div>
        {nothingMatches && (
          <SidebarNoResults
            things={things}
            query={value}
            onClear={onClearSearch ?? (() => onValueChange(""))}
            data-testid={noResultsTestId}
            clearTestId={noResultsClearTestId}
            actions={noResultsActions}
          />
        )}
      </>
    );
  }
);
