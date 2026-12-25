import { useState, useRef, useEffect, useCallback, useId } from "react";
import { X, ChevronUp, ChevronDown, CaseSensitive, Regex, WholeWord } from "lucide-react";
import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { useAppStore } from "@/store/appStore";
import { Button, Input, Tooltip } from "@/components/ui";
import { useTerminalRegistry } from "./TerminalRegistry";
import { escapeRegExp, isValidSearchPattern } from "./terminalSearchPattern";
import { useSearchBarReserve } from "./searchBarReserve";
import "./TerminalSearchBar.css";
import { isImeComposing } from "@/utils/imeComposition";
import { matchCountLabel, matchPositionLabel, searchPlaceholder } from "@/utils/searchHighlight";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { rememberSearchQuery, rememberedSearchQuery } from "./terminalSearchQueries";

/** Shown in the count slot while a regex pattern does not compile. */
const INVALID_PATTERN_TEXT = "Invalid pattern";

interface TerminalSearchBarProps {
  tabId: string;
}

/**
 * The match summary for the current search, in the one search wording
 * (#8578): "2 of 7" as the editor's find says it, and "No matches".
 */
function formatMatchCount(results: ISearchResultChangeEvent | null): string {
  if (!results) return "";
  // `resultIndex` is -1 when no single match is selected (e.g. the highlight
  // threshold was exceeded); fall back to a plain total in that case.
  if (results.resultIndex < 0) return matchCountLabel(results.resultCount);
  return matchPositionLabel(results.resultIndex + 1, results.resultCount);
}

/** What the field says it searches: "Search terminal output" (#8578). */
const FIELD_LABEL = searchPlaceholder("terminal output");

/**
 * Why Previous and Next are off, or `null` when there is a match to go to
 * (#8493): nothing typed, a pattern that does not compile, or no matches.
 */
function navigationDisabledReason(
  query: string,
  invalid: boolean,
  results: ISearchResultChangeEvent | null
): string | null {
  if (!query) return "Type something to find";
  if (invalid) return "Fix the pattern to search";
  if (results?.resultCount === 0) return "No matches to go to";
  return null;
}

export function TerminalSearchBar({ tabId }: TerminalSearchBarProps) {
  const visible = useAppStore((s) => s.terminalSearchVisible[tabId] ?? false);
  const setVisible = useAppStore((s) => s.setTerminalSearchVisible);
  const {
    findNext,
    findPrevious,
    clearSearchDecorations,
    focusTerminal,
    onSearchResults,
    getTerminalSelection,
  } = useTerminalRegistry();

  const [query, setQuery] = useState(() => rememberedSearchQuery(tabId));
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [results, setResults] = useState<ISearchResultChangeEvent | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const countId = useId();

  // Read through a ref so toggling regex mode does not re-run the open effect.
  const useRegexRef = useRef(useRegex);
  useRegexRef.current = useRegex;

  // An incomplete regex (`(`, `[`, a trailing `\`) must never reach the addon,
  // which compiles it without a try/catch (#6527).
  const invalid = query !== "" && !isValidSearchPattern(query, { regex: useRegex, caseSensitive });

  useEffect(() => {
    rememberSearchQuery(tabId, query);
  }, [tabId, query]);

  // On open: pre-fill a single-line terminal selection (escaped in regex mode),
  // otherwise keep the last query; then focus and select it so typing replaces it.
  useEffect(() => {
    if (!visible) return;
    const selection = getTerminalSelection(tabId);
    if (selection && !/[\r\n]/.test(selection)) {
      setQuery(useRegexRef.current ? escapeRegExp(selection) : selection);
    }
    // Delay slightly so the element is rendered
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [visible, tabId, getTerminalSelection]);

  // Reflect the addon's match count (current index + total) in the UI.
  useEffect(() => onSearchResults(tabId, setResults), [tabId, onSearchResults]);

  // Clear decorations, the search's own selection and the stale count when the
  // query becomes empty (#6552).
  useEffect(() => {
    if (!query) {
      clearSearchDecorations(tabId, { clearSearchSelection: true });
      setResults(null);
    }
  }, [query, tabId, clearSearchDecorations]);

  const handleFindNext = useCallback(() => {
    if (query && !invalid && results?.resultCount !== 0)
      findNext(tabId, query, { caseSensitive, regex: useRegex, wholeWord });
  }, [tabId, query, invalid, results, caseSensitive, useRegex, wholeWord, findNext]);

  const handleFindPrevious = useCallback(() => {
    if (query && !invalid && results?.resultCount !== 0) {
      findPrevious(tabId, query, { caseSensitive, regex: useRegex, wholeWord });
    }
  }, [tabId, query, invalid, results, caseSensitive, useRegex, wholeWord, findPrevious]);

  // The query is kept (not cleared) so reopening the bar restores it.
  const handleClose = useCallback(() => {
    setVisible(tabId, false);
    clearSearchDecorations(tabId);
    focusTerminal(tabId);
  }, [tabId, setVisible, clearSearchDecorations, focusTerminal]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Prevent terminal shortcuts from firing while typing in search
      e.stopPropagation();

      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        handleClose();
      } else if (e.key === "Enter") {
        if (e.shiftKey) {
          handleFindPrevious();
        } else {
          handleFindNext();
        }
      }
    },
    [handleClose, handleFindNext, handleFindPrevious]
  );

  // Trigger search on query/option changes. An invalid pattern clears the old
  // highlights, the selected match and the count instead of searching (#6552).
  useEffect(() => {
    if (!visible || !query) return;
    if (invalid) {
      clearSearchDecorations(tabId, { clearSearchSelection: true });
      setResults(null);
      return;
    }
    // Start at the current match, not past it: a changed option keeps the
    // match the user is on when it still qualifies (#8493).
    findNext(
      tabId,
      query,
      { caseSensitive, regex: useRegex, wholeWord },
      { fromCurrentMatch: true }
    );
  }, [
    query,
    invalid,
    caseSensitive,
    useRegex,
    wholeWord,
    visible,
    tabId,
    findNext,
    clearSearchDecorations,
  ]);

  // While open, the terminal starts below the bar instead of under it (#6621).
  useSearchBarReserve(barRef, visible);

  const matchCount = invalid ? INVALID_PATTERN_TEXT : formatMatchCount(query ? results : null);
  const navOffReason = navigationDisabledReason(query, invalid, results);

  if (!visible) return null;

  return (
    // Not a control: it catches Enter / Escape bubbling up from its field and buttons.
    <div ref={barRef} className="terminal-search-bar" role="presentation" onKeyDown={handleKeyDown}>
      <Input
        ref={inputRef}
        className="terminal-search-bar__input"
        size="sm"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={FIELD_LABEL}
        aria-label={FIELD_LABEL}
        error={invalid}
        aria-describedby={invalid ? countId : undefined}
        spellCheck={false}
      />
      <span
        id={countId}
        className={
          invalid
            ? "terminal-search-bar__count terminal-search-bar__count--invalid"
            : "terminal-search-bar__count"
        }
        aria-live="polite"
        role="status"
      >
        {matchCount}
      </span>
      <Tooltip content="Match case" side="bottom">
        <Button
          variant={caseSensitive ? "secondary" : "ghost"}
          size="sm"
          icon={<CaseSensitive size={ICON_SIZE.sm} />}
          onClick={() => setCaseSensitive(!caseSensitive)}
          aria-label="Match case"
          aria-pressed={caseSensitive}
        />
      </Tooltip>
      <Tooltip content="Match whole word" side="bottom">
        <Button
          variant={wholeWord ? "secondary" : "ghost"}
          size="sm"
          icon={<WholeWord size={ICON_SIZE.sm} />}
          onClick={() => setWholeWord(!wholeWord)}
          aria-label="Match whole word"
          aria-pressed={wholeWord}
        />
      </Tooltip>
      <Tooltip content="Use regular expression" side="bottom">
        <Button
          variant={useRegex ? "secondary" : "ghost"}
          size="sm"
          icon={<Regex size={ICON_SIZE.sm} />}
          onClick={() => setUseRegex(!useRegex)}
          aria-label="Use regular expression"
          aria-pressed={useRegex}
        />
      </Tooltip>
      {/* The tooltips name the keys the field already answers to (#6561). */}
      {/* Off with nothing to go to, saying why (#8493): a span anchors the
          tooltip, which a disabled button cannot open itself (as #7547). */}
      <Tooltip
        content={navOffReason ?? "Previous (Shift+Enter)"}
        side="bottom"
        data-testid="terminal-search-previous-tooltip"
      >
        <span className="terminal-search-bar__nav-anchor">
          <Button
            variant="ghost"
            size="sm"
            icon={<ChevronUp size={ICON_SIZE.sm} />}
            onClick={handleFindPrevious}
            disabled={navOffReason !== null}
            aria-label={navOffReason ? `Previous match: ${navOffReason}` : "Previous match"}
            aria-keyshortcuts="Shift+Enter"
          />
        </span>
      </Tooltip>
      <Tooltip
        content={navOffReason ?? "Next (Enter)"}
        side="bottom"
        data-testid="terminal-search-next-tooltip"
      >
        <span className="terminal-search-bar__nav-anchor">
          <Button
            variant="ghost"
            size="sm"
            icon={<ChevronDown size={ICON_SIZE.sm} />}
            onClick={handleFindNext}
            disabled={navOffReason !== null}
            aria-label={navOffReason ? `Next match: ${navOffReason}` : "Next match"}
            aria-keyshortcuts="Enter"
          />
        </span>
      </Tooltip>
      <Tooltip content="Close" side="bottom">
        <Button
          variant="ghost"
          size="sm"
          icon={<X size={ICON_SIZE.sm} />}
          onClick={handleClose}
          aria-label="Close search"
        />
      </Tooltip>
    </div>
  );
}
