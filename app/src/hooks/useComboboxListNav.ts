import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { isImeComposing } from "@/utils/imeComposition";

/** Options for {@link useComboboxListNav}. */
export interface UseComboboxListNavOptions<T> {
  /** The selectable options, in display (= keyboard navigation) order. */
  items: readonly T[];
  /** Called when an option is picked with Enter or a click. */
  onSelect: (item: T) => void;
  /**
   * Called for Alt+Enter on the active option (#9224): a picker's second
   * action, such as the palette's "another session". When given, Alt+Enter
   * is never Enter: with no active option it does nothing, so it never runs
   * the plain pick the user pressed it to avoid. Without it, Alt+Enter acts
   * as Enter.
   */
  onAltEnter?: (item: T) => void;
  /**
   * Any value whose change re-targets the top option (typically the query).
   * Compared by identity, like an effect dependency.
   */
  resetKey?: unknown;
  /**
   * The option a reset (a `resetKey` change) highlights. Default `0`, the top
   * option; ignored in autocomplete mode. A picker whose top option does
   * nothing can start on the first that does (#8733). Read at the reset only,
   * so a list that refreshes under the user never moves their highlight.
   */
  startIndex?: number;
  /**
   * DOM id of the listbox. Defaults to a `useId()`-derived id. Option ids are
   * derived from it as `${listId}-opt-${key}`.
   */
  listId?: string;
  /**
   * Stable key of an option, used as the suffix of its DOM id. Defaults to the
   * option's index. Characters unsafe in a DOM id are replaced with `_`.
   */
  getItemKey?: (item: T, index: number) => string;
  /** Whether Home / End jump to the first / last option. Default `false`. */
  homeEnd?: boolean;
  /**
   * Called for any keydown the hook does not handle itself (after the IME
   * guard), e.g. a picker's Backspace-to-go-back.
   */
  onUnhandledKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  /**
   * Autocomplete mode (#4646). Default `false` (an always-open search picker
   * that always highlights an option). When `true`, "no option highlighted"
   * (index `-1`) is a valid state: the list starts and resets to `-1`,
   * ArrowDown from `-1` goes to the first option and ArrowUp to the last, and
   * Enter with nothing highlighted is forwarded to `onUnhandledKeyDown` (so
   * the caller can submit the typed text).
   */
  autocomplete?: boolean;
  /**
   * Whether the listbox is currently shown. Default `true`. While `false`, the
   * hook navigates nothing — every key goes to `onUnhandledKeyDown` — and there
   * is no active option (`activeIndex` is `-1`). The highlighted position is
   * kept, so reopening the list restores it.
   */
  open?: boolean;
  /**
   * Called when Escape is pressed while the list is open. When provided, the
   * hook handles Escape itself (prevents the default and clears the highlight
   * in autocomplete mode); otherwise Escape is forwarded to `onUnhandledKeyDown`.
   */
  onClose?: () => void;
}

/** Props to spread onto an option row. */
export interface ComboboxOptionProps {
  id: string;
  role: "option";
  "aria-selected": boolean;
  onMouseMove: () => void;
  onClick: () => void;
}

/** What {@link useComboboxListNav} returns. */
export interface ComboboxListNav<T> {
  /**
   * Index of the active option, clamped into range; `-1` when there are none,
   * when the list is closed, or (autocomplete mode) when none is highlighted.
   */
  activeIndex: number;
  /** Move the active option (e.g. to reset it when switching sub-pickers). */
  setActiveIndex: (index: number) => void;
  /** The active option, or `undefined` when there is none (see `activeIndex`). */
  activeItem: T | undefined;
  /** DOM id of the active option, for `aria-activedescendant`. */
  activeId: string | undefined;
  /** DOM id of the listbox, for `aria-controls`. */
  listId: string;
  /** DOM id of the option at `index`. */
  optionId: (index: number) => string;
  /** Keydown handler for the combobox input. */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  /**
   * The combobox ARIA wiring and keydown handler for the search input.
   * `aria-expanded` is left to the caller, whose semantics differ per picker.
   */
  inputProps: {
    role: "combobox";
    "aria-autocomplete": "list";
    "aria-controls": string;
    "aria-activedescendant": string | undefined;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  };
  /** Props for the listbox element. */
  listboxProps: { id: string; role: "listbox" };
  /** Props for the option row at `index`. */
  getOptionProps: (index: number) => ComboboxOptionProps;
}

/** Rows a Page Up / Page Down moves when the list has no layout to measure. */
export const FALLBACK_PAGE_ROWS = 10;

/**
 * How many option rows fit in the list's visible height right now (#9918), at
 * least 1. The viewport is the listbox, or the nearest ancestor that scrolls
 * it (the workspace connection picker scrolls in its panel); a list that does
 * not scroll at all is one page. Without a measurable row (no layout, as in
 * jsdom) it is {@link FALLBACK_PAGE_ROWS}.
 */
function visiblePageRows(listId: string, rowId: string | undefined): number {
  const list = document.getElementById(listId);
  if (!list) return FALLBACK_PAGE_ROWS;
  const row =
    (rowId ? document.getElementById(rowId) : null) ??
    list.querySelector<HTMLElement>('[role="option"]');
  const rowHeight = row?.offsetHeight ?? 0;
  if (rowHeight <= 0) return FALLBACK_PAGE_ROWS;
  let viewport: HTMLElement = list;
  for (let el: HTMLElement | null = list; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight) {
      viewport = el;
      break;
    }
  }
  return Math.max(1, Math.floor(viewport.clientHeight / rowHeight));
}

/** Make a string safe to embed in a DOM id. */
function idPart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * Shared keyboard navigation for search pickers built on the WAI-ARIA combobox
 * pattern (#4517): DOM focus stays in a search input whose
 * `aria-activedescendant` points at the active option of a `role="listbox"`.
 *
 * Owns the active index (clamped when the list shrinks), ArrowUp/ArrowDown with
 * wrap-around, Page Up / Page Down by one visible page without wrapping
 * (#9918), optional Home/End, Enter to pick, Alt+Enter for an optional
 * second action (then never a plain pick, #9224), the IME-composition guard
 * (#3767), reset-to-top whenever `resetKey` changes, scrolling the active option
 * into view, and the listbox / option DOM ids. Hovering an option makes it
 * active and clicking it picks it.
 *
 * With `autocomplete`, `open` and `onClose` it also drives autocomplete
 * comboboxes whose dropdown opens and closes and where "nothing highlighted"
 * is valid (#4646).
 */
export function useComboboxListNav<T>({
  items,
  onSelect,
  onAltEnter,
  resetKey,
  startIndex = 0,
  listId: listIdOption,
  getItemKey,
  homeEnd = false,
  onUnhandledKeyDown,
  autocomplete = false,
  open = true,
  onClose,
}: UseComboboxListNavOptions<T>): ComboboxListNav<T> {
  const generatedId = useId();
  const listId = listIdOption ?? `${generatedId}-listbox`;
  // The index a reset returns to: the top option, or none in autocomplete mode.
  const restIndex = autocomplete ? -1 : 0;
  const [rawIndex, setActiveIndex] = useState(restIndex);

  const count = items.length;
  const activeIndex = !open || count === 0 ? -1 : Math.min(rawIndex, count - 1);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;

  const optionId = useCallback(
    (index: number) => {
      const item = items[index];
      const key = getItemKey && item !== undefined ? getItemKey(item, index) : String(index);
      return `${listId}-opt-${idPart(key)}`;
    },
    [items, getItemKey, listId]
  );
  const activeId = activeIndex >= 0 ? optionId(activeIndex) : undefined;

  // The latest start index, for the reset below; kept current before it runs.
  const startIndexRef = useRef(startIndex);
  useEffect(() => {
    startIndexRef.current = startIndex;
  }, [startIndex]);

  // A new query (or other reset trigger) re-targets the top option, or the
  // start option (or, in autocomplete mode, clears the highlight).
  useEffect(() => {
    setActiveIndex(autocomplete ? -1 : startIndexRef.current);
  }, [resetKey, autocomplete]);

  // Keep the active option scrolled into view while navigating by keyboard,
  // and when the results under it change.
  useEffect(() => {
    if (!activeId) return;
    // jsdom has no scrollIntoView, hence the optional call.
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, items]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (isImeComposing(event)) return;
      if (!open) {
        onUnhandledKeyDown?.(event);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((i) => (count === 0 ? restIndex : (Math.min(i, count - 1) + 1) % count));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((i) =>
          count === 0 ? restIndex : i < 0 ? count - 1 : (Math.min(i, count - 1) - 1 + count) % count
        );
      } else if (event.key === "PageDown" || event.key === "PageUp") {
        // One visible page, stopping at the ends like Home / End (#9918).
        event.preventDefault();
        if (count === 0) return;
        const page = visiblePageRows(listId, activeId);
        const down = event.key === "PageDown";
        setActiveIndex((i) => {
          const from = Math.min(i, count - 1);
          if (from < 0) return down ? Math.min(page - 1, count - 1) : 0;
          return Math.max(0, Math.min(count - 1, from + (down ? page : -page)));
        });
      } else if (homeEnd && event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
      } else if (homeEnd && event.key === "End") {
        event.preventDefault();
        setActiveIndex(Math.max(0, count - 1));
      } else if (event.key === "Enter" && event.altKey && onAltEnter) {
        // Never Enter where a second action is given (#9224): it, or nothing.
        event.preventDefault();
        if (activeItem !== undefined) onAltEnter?.(activeItem);
      } else if (event.key === "Enter" && (!autocomplete || activeItem !== undefined)) {
        event.preventDefault();
        if (activeItem !== undefined) onSelect(activeItem);
      } else if (event.key === "Escape" && onClose) {
        event.preventDefault();
        if (autocomplete) setActiveIndex(-1);
        onClose();
      } else {
        onUnhandledKeyDown?.(event);
      }
    },
    [
      open,
      count,
      restIndex,
      listId,
      activeId,
      homeEnd,
      autocomplete,
      activeItem,
      onSelect,
      onAltEnter,
      onClose,
      onUnhandledKeyDown,
    ]
  );

  const getOptionProps = useCallback(
    (index: number): ComboboxOptionProps => ({
      id: optionId(index),
      role: "option",
      "aria-selected": index === activeIndex,
      onMouseMove: () => setActiveIndex(index),
      onClick: () => {
        const item = items[index];
        if (item !== undefined) onSelect(item);
      },
    }),
    [optionId, activeIndex, items, onSelect]
  );

  return {
    activeIndex,
    setActiveIndex,
    activeItem,
    activeId,
    listId,
    optionId,
    handleKeyDown,
    inputProps: {
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-controls": listId,
      "aria-activedescendant": activeId,
      onKeyDown: handleKeyDown,
    },
    listboxProps: { id: listId, role: "listbox" },
    getOptionProps,
  };
}
