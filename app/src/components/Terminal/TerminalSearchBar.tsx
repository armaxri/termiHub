import { useState, useRef, useEffect, useCallback, useId } from "react";
import { X, ChevronUp, ChevronDown, CaseSensitive, Regex, WholeWord } from "lucide-react";
import type { ISearchResultChangeEvent } from "@xterm/addon-search";
import { useAppStore } from "@/store/appStore";
import { Button, Input, Tooltip } from "@/components/ui";
import { useTerminalRegistry } from "./TerminalRegistry";
import {
  escapeRegExp,
  isValidSearchPattern,
  TERMINAL_SEARCH_MATCH_LIMIT,
} from "./terminalSearchPattern";
import { useSearchBarReserve } from "./searchBarReserve";
import "./TerminalSearchBar.css";
import { isImeComposing } from "@/utils/imeComposition";
import {
  matchCountAtLeastLabel,
  matchCountLabel,
  matchPositionAtLeastLabel,
  matchPositionLabel,
  searchPlaceholder,
} from "@/utils/searchHighlight";
import {
  findOptionAriaKeyShortcut,
  findOptionCombo,
  findOptionKey,
  isFindKey,
  type FindOption,
} from "@/utils/findKey";
import { eventMatchesSingleBinding, formatComboForDisplay } from "@/services/keybindings";
import { isMac } from "@/utils/platform";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { rememberSearchQuery, rememberedSearchQuery } from "./terminalSearchQueries";
import { TerminalSearchOptionsMenu } from "./TerminalSearchOptionsMenu";

/** Shown in the count slot while a regex pattern does not compile. */
const INVALID_PATTERN_TEXT = "Invalid pattern";

interface TerminalSearchBarProps {
  tabId: string;
}

/**
 * The match summary for the current search, in the one search wording
 * (#8578): "2 of 7" as the editor's find says it, and "No matches". A count
 * past the addon's limit says so (#9457): "2 of 5,000+", "5,000+ matches".
 */
export function formatMatchCount(results: ISearchResultChangeEvent | null): string {
  if (!results) return "";
  const capped = results.resultCount > TERMINAL_SEARCH_MATCH_LIMIT;
  // `resultIndex` is -1 when no single match is selected (e.g. the current
  // match lies past the highlight limit); fall back to a plain total then.
  const position = results.resultIndex + 1;
  if (capped) {
    return position < 1 || position > TERMINAL_SEARCH_MATCH_LIMIT
      ? matchCountAtLeastLabel(TERMINAL_SEARCH_MATCH_LIMIT)
      : matchPositionAtLeastLabel(position, TERMINAL_SEARCH_MATCH_LIMIT);
  }
  if (position < 1) return matchCountLabel(results.resultCount);
  return matchPositionLabel(position, results.resultCount);
}

/** The option toggles, with the editor-find key each answers to (#9457). */
const OPTION_TOGGLES: { option: FindOption; label: string }[] = [
  { option: "caseSensitive", label: "Match case" },
  { option: "wholeWord", label: "Match whole word" },
  { option: "regex", label: "Use regular expression" },
];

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
  // Bumped by every find request, so an open bar takes focus again (#9457).
  const focusRequest = useAppStore((s) => s.terminalSearchFocusRequest[tabId] ?? 0);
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

  // On open, and on each find request while open (#9457): pre-fill a
  // single-line terminal selection (escaped in regex mode), otherwise keep the
  // last query; then focus and select it so typing replaces it.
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
  }, [visible, focusRequest, tabId, getTerminalSelection]);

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

  // Find next / previous in terminal (#9864) step from the terminal without
  // taking focus; with nothing searched yet the field takes focus instead.
  useEffect(() => {
    if (!visible) return;
    const onStep = (step: () => void) => (e: Event) => {
      if ((e as CustomEvent<{ tabId: string }>).detail?.tabId !== tabId) return;
      if (query) {
        step();
        return;
      }
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    const next = onStep(handleFindNext);
    const previous = onStep(handleFindPrevious);
    window.addEventListener("termihub:find-next-in-terminal", next);
    window.addEventListener("termihub:find-previous-in-terminal", previous);
    return () => {
      window.removeEventListener("termihub:find-next-in-terminal", next);
      window.removeEventListener("termihub:find-previous-in-terminal", previous);
    };
  }, [visible, tabId, query, handleFindNext, handleFindPrevious]);

  // The query is kept (not cleared) so reopening the bar restores it.
  const handleClose = useCallback(() => {
    setVisible(tabId, false);
    clearSearchDecorations(tabId);
    focusTerminal(tabId);
  }, [tabId, setVisible, clearSearchDecorations, focusTerminal]);

  const toggleOption = useCallback((option: FindOption) => {
    if (option === "caseSensitive") setCaseSensitive((v) => !v);
    else if (option === "wholeWord") setWholeWord((v) => !v);
    else setUseRegex((v) => !v);
  }, []);

  const optionOn: Record<FindOption, boolean> = {
    caseSensitive,
    wholeWord,
    regex: useRegex,
  };
  const optionIcon: Record<FindOption, React.ReactNode> = {
    caseSensitive: <CaseSensitive size={ICON_SIZE.sm} />,
    wholeWord: <WholeWord size={ICON_SIZE.sm} />,
    regex: <Regex size={ICON_SIZE.sm} />,
  };

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Prevent terminal shortcuts from firing while typing in search
      e.stopPropagation();
      // A key in the portalled options menu bubbles here through React, but
      // is the menu's own: Escape closes the menu, not the bar (#9860).
      if (!barRef.current?.contains(e.target as Node)) return;

      if (isImeComposing(e)) return;
      const mac = isMac();
      // The editor-find keys toggle the options (#9457).
      const option = findOptionKey(e, mac);
      if (option) {
        e.preventDefault();
        toggleOption(option);
        return;
      }
      // The find key in the bar selects the query, as on open (#9457).
      if (isFindKey(e, mac) || eventMatchesSingleBinding(e.nativeEvent, "find-in-terminal")) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      // Find next / previous in terminal (Cmd+G / Cmd+Shift+G on macOS)
      // step here as Enter / Shift+Enter do (#9864).
      if (eventMatchesSingleBinding(e.nativeEvent, "find-next-in-terminal")) {
        e.preventDefault();
        handleFindNext();
        return;
      }
      if (eventMatchesSingleBinding(e.nativeEvent, "find-previous-in-terminal")) {
        e.preventDefault();
        handleFindPrevious();
        return;
      }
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
    [handleClose, handleFindNext, handleFindPrevious, toggleOption]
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
      {/* The buttons stay together: in a narrow slot they wrap as one group
          onto the row under the field (#9860). */}
      <div className="terminal-search-bar__actions">
        {/* Each toggle names the editor-find key it answers to (#9457). */}
        {OPTION_TOGGLES.map(({ option, label }) => {
          const mac = isMac();
          return (
            <Tooltip
              key={option}
              content={`${label} (${formatComboForDisplay(findOptionCombo(option, mac), mac)})`}
              side="bottom"
            >
              <Button
                variant={optionOn[option] ? "secondary" : "ghost"}
                size="sm"
                iconOnly
                className="terminal-search-bar__toggle"
                icon={optionIcon[option]}
                onClick={() => toggleOption(option)}
                aria-label={label}
                aria-pressed={optionOn[option]}
                aria-keyshortcuts={findOptionAriaKeyShortcut(option, mac)}
              />
            </Tooltip>
          );
        })}
        {/* Below 360 px the toggles fold into this one menu (#9860). */}
        <TerminalSearchOptionsMenu options={OPTION_TOGGLES} on={optionOn} onToggle={toggleOption} />
        {/* The tooltips name the keys the field already answers to (#6561). */}
        {/* Off with nothing to go to, saying why (#8493): off with a reason
          (#9023), so Tab still reaches them and focus shows the reason. */}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<ChevronUp size={ICON_SIZE.sm} />}
          onClick={handleFindPrevious}
          tooltip="Previous (Shift+Enter)"
          tooltipSide="bottom"
          tooltipTestId="terminal-search-previous-tooltip"
          disabledReason={navOffReason}
          aria-label="Previous match"
          aria-keyshortcuts="Shift+Enter"
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<ChevronDown size={ICON_SIZE.sm} />}
          onClick={handleFindNext}
          tooltip="Next (Enter)"
          tooltipSide="bottom"
          tooltipTestId="terminal-search-next-tooltip"
          disabledReason={navOffReason}
          aria-label="Next match"
          aria-keyshortcuts="Enter"
        />
        <Tooltip content="Close" side="bottom">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<X size={ICON_SIZE.sm} />}
            onClick={handleClose}
            aria-label="Close search"
          />
        </Tooltip>
      </div>
    </div>
  );
}
