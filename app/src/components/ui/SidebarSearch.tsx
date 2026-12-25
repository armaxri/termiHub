import { forwardRef, useRef } from "react";
import type React from "react";
import { t } from "@/i18n/catalog";
import { searchPlaceholder } from "@/utils/searchHighlight";
import { isImeComposing } from "@/utils/imeComposition";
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
  /**
   * Enter in the field (#8576): open or activate the top hit, the same as
   * Enter on its row. Every view passes it, so Enter means one thing in every
   * sidebar search.
   */
  onActivateTopHit?: () => void;
  /**
   * Keys typed in the field, before the shared ones (Enter, ArrowDown,
   * Escape). A handler that calls `preventDefault()` keeps the shared key out.
   */
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  /** `data-testid` of the field. */
  "data-testid"?: string;
  /** `data-testid` of the clear button. */
  clearTestId?: string;
  /** `data-testid` of the match count. */
  countTestId?: string;
}

/**
 * A row the search's ArrowDown can land on (#8576): a tree row, or a plain row
 * marked `data-sidebar-result` (Network tools' launchers).
 */
export const SIDEBAR_RESULT_SELECTOR = '[role="treeitem"], [data-sidebar-result]';

/** Whether `el` shows, judged without layout (jsdom has none): no hidden ancestor below `root`. */
function shows(el: HTMLElement, root: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    if (node.style.display === "none") return false;
  }
  return true;
}

/** The first result row shown after the search `field` in its view, if any. */
export function firstSidebarResult(field: HTMLElement): HTMLElement | null {
  const view = field.parentElement;
  if (!view) return null;
  for (const el of view.querySelectorAll<HTMLElement>(SIDEBAR_RESULT_SELECTOR)) {
    const after = field.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (after && !field.contains(el) && shows(el, view)) return el;
  }
  return null;
}

/**
 * The one sidebar search (#7904): the second part of every sidebar view's
 * header, under its `SidebarToolbar` and above its content. It owns the
 * wording ("Search <things>", "Clear search"), the optional match count, the
 * one no-results block under the field (#8175) and the rule that it shows
 * whenever the list has items, so the views cannot drift. See `docs/design-system.md` ("Sidebars and lists").
 *
 * It also owns the keys (#8576), the same in every view: Enter opens the top
 * hit (`onActivateTopHit`), ArrowDown moves to the first result, Escape clears
 * the search and, pressed again on an empty field, leaves it. Cmd/Ctrl+F
 * anywhere in the sidebar focuses it (bound by `Sidebar`). The keys are the
 * `sidebarSearch` entries of `services/localKeys.ts`.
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
      onActivateTopHit,
      onKeyDown,
      "data-testid": testId,
      clearTestId,
      countTestId,
    },
    ref
  ) {
    const fieldRef = useRef<HTMLDivElement>(null);
    if (!hasItems) return null;
    const label = searchPlaceholder(things);
    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented || isImeComposing(event)) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "Enter") {
        if (!onActivateTopHit) return;
        event.preventDefault();
        onActivateTopHit();
      } else if (event.key === "ArrowDown") {
        const first = fieldRef.current && firstSidebarResult(fieldRef.current);
        if (!first) return;
        event.preventDefault();
        first.focus();
      } else if (event.key === "Escape") {
        // Explicit, not the browser's own clear of a search field, which not
        // every WebView does (#8576).
        event.preventDefault();
        if (value) {
          event.stopPropagation();
          onValueChange("");
        } else {
          event.currentTarget.blur();
        }
      }
    };
    return (
      <>
        <div className="sidebar-search" ref={fieldRef}>
          <SearchInput
            ref={ref}
            value={value}
            onValueChange={onValueChange}
            onKeyDown={handleKeyDown}
            placeholder={label}
            aria-label={label}
            aria-keyshortcuts="Enter ArrowDown Escape Control+F Meta+F"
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
