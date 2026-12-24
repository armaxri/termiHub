import type { IDisposable, Terminal as XTerm } from "@xterm/xterm";
import type { SearchAddon, ISearchDecorationOptions, ISearchOptions } from "@xterm/addon-search";
// Imported from the engine module (not the `@/themes` barrel): component tests
// stub the barrel with only a few functions.
import { getCurrentTheme } from "@/themes/engine";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { isValidSearchPattern } from "./terminalSearchPattern";
import { terminalSearchColors, type TerminalSearchColors } from "./terminalSearchColors";

/** How a search step starts. */
export interface SearchStepOptions {
  /**
   * Search again from the start of the current match instead of past it, so a
   * changed option (Match case, Match whole word, regex) keeps the current
   * match when it still qualifies (#8493).
   */
  fromCurrentMatch?: boolean;
}

/**
 * Build the decoration options passed to every search so the search addon
 * highlights all matches AND emits `onDidChangeResults` (the addon only fires
 * that event — the source of the "current / total" count — when `decorations`
 * are set). The colours come from the active theme (#8493).
 */
export function buildSearchDecorations(
  colors: TerminalSearchColors = terminalSearchColors(getCurrentTheme())
): ISearchDecorationOptions {
  return {
    matchBackground: colors.matchBackground,
    matchBorder: colors.matchBorder,
    matchOverviewRuler: colors.matchOverviewRuler,
    activeMatchBackground: colors.activeMatchBackground,
    activeMatchBorder: colors.activeMatchBorder,
    activeMatchColorOverviewRuler: colors.activeMatchOverviewRuler,
  };
}

/**
 * Run one search step on `addon`, never letting it throw (#6527). An invalid
 * regex is rejected up front (and stale highlights cleared) because the addon
 * compiles the term with no try/catch; anything else the addon throws is caught
 * and logged at debug level so a search can never crash the terminal panel.
 */
export function runSearch(
  addon: SearchAddon,
  direction: "findNext" | "findPrevious",
  query: string,
  options?: ISearchOptions,
  step?: SearchStepOptions
): boolean {
  if (!isValidSearchPattern(query, options)) {
    addon.clearDecorations();
    return false;
  }
  try {
    // The addon resumes past the current match when the term is unchanged.
    // Forgetting the cached term makes it resume from the match's start, so
    // an option change keeps a match that still qualifies (#8493).
    if (step?.fromCurrentMatch) addon.clearDecorations();
    // Always pass decorations: the addon only highlights all matches and emits
    // the `onDidChangeResults` count event when decorations are set.
    return addon[direction](query, { ...options, decorations: buildSearchDecorations() });
  } catch (err) {
    frontendLog("terminal-search", `${direction} failed: ${errorMessage(err)}`);
    return false;
  }
}

/**
 * Identify the terminal's current selection by its buffer range, or `undefined`
 * when nothing is selected. Used to tell the search's own selection apart from
 * one the user made (#6552).
 */
export function selectionKey(xterm: XTerm): string | undefined {
  const pos = xterm.getSelectionPosition();
  if (!pos) return undefined;
  return `${pos.start.x},${pos.start.y}-${pos.end.x},${pos.end.y}`;
}

/**
 * Mark the current match, which the addon has just selected, with its own
 * decoration drawn above the selection (#8493): the addon draws its current
 * match under the selection, so on its own the match looked exactly like a
 * selection the user made. The mark fills the match in the theme's match hue
 * with readable text, and goes away once the selection moves off the match.
 * Returns `undefined` when nothing is selected.
 */
export function decorateCurrentMatch(
  xterm: XTerm,
  colors: TerminalSearchColors = terminalSearchColors(getCurrentTheme())
): IDisposable | undefined {
  const pos = xterm.getSelectionPosition();
  const key = selectionKey(xterm);
  if (!pos || !key) return undefined;
  const cols = xterm.cols;
  const buffer = xterm.buffer.active;
  let size = (pos.end.y - pos.start.y) * cols + pos.end.x - pos.start.x;
  let row = pos.start.y;
  let col = pos.start.x;
  const parts: IDisposable[] = [];
  while (size > 0 && col < cols) {
    const width = Math.min(cols - col, size);
    const marker = xterm.registerMarker(row - (buffer.baseY + buffer.cursorY));
    const decoration = marker
      ? xterm.registerDecoration({
          marker,
          x: col,
          width,
          backgroundColor: colors.activeMatchBackground,
          foregroundColor: colors.activeMatchForeground,
          layer: "top",
        })
      : undefined;
    if (marker) parts.push(marker);
    if (decoration) parts.push(decoration);
    size -= width;
    col = 0;
    row += 1;
  }
  const dispose = () => {
    for (const part of parts.splice(0)) part.dispose();
    selectionListener.dispose();
  };
  const selectionListener = xterm.onSelectionChange(() => {
    if (selectionKey(xterm) !== key) dispose();
  });
  return { dispose };
}
