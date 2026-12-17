import { forwardRef } from "react";
import type React from "react";
import { t, tf } from "@/i18n/catalog";
import { SearchInput } from "./SearchInput";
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
 * wording ("Search <things>", "Clear search"), the optional match count and
 * the rule that it shows whenever the list has items, so the views cannot
 * drift. See `docs/design-system.md` ("Sidebars and lists").
 */
export const SidebarSearch = forwardRef<HTMLInputElement, SidebarSearchProps>(
  function SidebarSearch(
    {
      things,
      value,
      onValueChange,
      hasItems,
      matchCount,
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
            {matchCount ?? ""}
          </span>
        )}
      </div>
    );
  }
);
