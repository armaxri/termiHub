import { Keyboard, Search } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";
import type { ShortcutSearchResult } from "./shortcutSearch";

/** How many shortcut actions a search lists before it points to the Keyboard page. */
export const SHORTCUT_RESULT_LIMIT = 8;

/** Props for {@link ShortcutSearchResults}. */
export interface ShortcutSearchResultsProps {
  /** The matching actions, in the Keyboard page's order. */
  results: ShortcutSearchResult[];
  /** The search as typed, for "Show all … shortcuts". */
  query: string;
  /**
   * The search written as keys (`Ctrl+Shift+W`) when it reads as keys
   * (#9143), else `null`. The Settings search finds shortcuts by name; a key
   * search is offered on the Keyboard page, which finds them by key.
   */
  keyQuery?: string | null;
  /**
   * Open Settings ▸ Keyboard with its shortcut search set to `text`, landing
   * on `action`'s row when one is given (#8913).
   */
  onOpenShortcuts: (text: string, action?: string) => void;
}

/**
 * The keyboard-shortcut actions a Settings search found (#7139), each a button
 * that opens Settings ▸ Keyboard with focus on that action's row (#8913). A long list stops at
 * {@link SHORTCUT_RESULT_LIMIT} and offers the rest on the Keyboard page. A
 * search that reads as keys leads with "Find ‘Ctrl+Shift+W’ in Keyboard
 * shortcuts" (#9143), also when no name matched, so a key search never ends in
 * "No settings or shortcuts match". Both hand-offs carry the search along.
 */
export function ShortcutSearchResults({
  results,
  query,
  keyQuery = null,
  onOpenShortcuts,
}: ShortcutSearchResultsProps) {
  const shown = results.slice(0, SHORTCUT_RESULT_LIMIT);
  const more = results.length - shown.length;
  return (
    <section className="settings-shortcut-results" data-testid="settings-shortcut-results">
      <div className="settings-panel__result-path">
        <span id="settings-shortcut-results-heading">General ▸ Keyboard ▸ Shortcuts</span>
        {more > 0 && !keyQuery && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenShortcuts(query.trim())}
            data-testid="settings-shortcut-results-all"
          >
            Show all {results.length} shortcuts
          </Button>
        )}
      </div>
      <ul
        className="settings-shortcut-results__list"
        aria-labelledby="settings-shortcut-results-heading"
      >
        {keyQuery && (
          <li>
            <button
              type="button"
              className="settings-shortcut-results__item"
              onClick={() => onOpenShortcuts(query.trim())}
              data-testid="settings-shortcut-results-find-key"
            >
              <Search size={ICON_SIZE.sm} aria-hidden="true" />
              <span className="settings-shortcut-results__label">
                Find ‘{keyQuery}’ in Keyboard shortcuts
              </span>
            </button>
          </li>
        )}
        {shown.map((result) => (
          <li key={result.action}>
            <button
              type="button"
              className="settings-shortcut-results__item"
              onClick={() => onOpenShortcuts("", result.action)}
              data-testid={`settings-shortcut-result-${result.action}`}
            >
              <Keyboard size={ICON_SIZE.sm} aria-hidden="true" />
              <span className="settings-shortcut-results__label">{result.label}</span>
              <span className="settings-shortcut-results__keys">
                {result.keys ?? UNSET_SHORTCUT_TEXT}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
