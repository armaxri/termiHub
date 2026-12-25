import { Keyboard } from "lucide-react";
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
   * Open Settings ▸ Keyboard with its shortcut search set to `text`, landing
   * on `action`'s row when one is given (#8913).
   */
  onOpenShortcuts: (text: string, action?: string) => void;
}

/**
 * The keyboard-shortcut actions a Settings search found (#7139), each a button
 * that opens Settings ▸ Keyboard with focus on that action's row (#8913). A long list stops at
 * {@link SHORTCUT_RESULT_LIMIT} and offers the rest on the Keyboard page.
 */
export function ShortcutSearchResults({
  results,
  query,
  onOpenShortcuts,
}: ShortcutSearchResultsProps) {
  const shown = results.slice(0, SHORTCUT_RESULT_LIMIT);
  const more = results.length - shown.length;
  return (
    <section className="settings-shortcut-results" data-testid="settings-shortcut-results">
      <div className="settings-panel__result-path">
        <span id="settings-shortcut-results-heading">General ▸ Keyboard ▸ Shortcuts</span>
        {more > 0 && (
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
