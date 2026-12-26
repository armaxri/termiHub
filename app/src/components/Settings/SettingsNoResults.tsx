import { Button, EmptyState } from "@/components/ui";
import { noResultsHint } from "@/utils/searchHighlight";
import { settingsNoResultsTitle } from "./settingsSearchA11y";

/** Props for {@link SettingsNoResults}. */
export interface SettingsNoResultsProps {
  /** The search as typed. */
  query: string;
  /**
   * The search is the "changed" filter (#7920): nothing found means no
   * (matching) setting differs from its default, so the dead-end help is moot.
   */
  changedOnly?: boolean;
  /** Empty the search box. */
  onClear: () => void;
  /** Open Settings ▸ Keyboard with the search in its shortcut search (#9143). */
  onBrowseShortcuts: () => void;
  /** Open the command palette, which also finds commands and connections. */
  onOpenPalette: () => void;
  /** How many settings and shortcuts are changed; the "changed" filter is offered when any (#8912). */
  changedCount?: number;
  /** Show the changed settings and shortcuts. */
  onShowChanged?: () => void;
}

/**
 * What a Settings search that found nothing offers (#7139): clear it, browse
 * the keyboard shortcuts, or look in the command palette with the search typed
 * in (#9223), instead of a dead end. Silent for a screen reader: the Settings
 * search's own announcement says the same line once (#9230).
 */
export function SettingsNoResults({
  query,
  changedOnly = false,
  onClear,
  onBrowseShortcuts,
  onOpenPalette,
  changedCount = 0,
  onShowChanged,
}: SettingsNoResultsProps) {
  if (changedOnly) {
    return (
      <EmptyState
        variant="panel"
        className="settings-panel__no-results"
        data-testid="settings-no-results"
        title={settingsNoResultsTitle(query)}
        description="A setting you change shows Reset to default and is listed here."
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={onClear}
            data-testid="settings-no-results-clear"
          >
            Clear search
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      variant="panel"
      className="settings-panel__no-results"
      data-testid="settings-no-results"
      title={settingsNoResultsTitle(query)}
      description={`${noResultsHint()} Or look for it elsewhere.`}
      action={
        <div className="settings-panel__no-results-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClear}
            data-testid="settings-no-results-clear"
          >
            Clear search
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onBrowseShortcuts}
            data-testid="settings-no-results-shortcuts"
          >
            Browse keyboard shortcuts
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onOpenPalette}
            data-testid="settings-no-results-palette"
          >
            Open the command palette
          </Button>
          {onShowChanged && changedCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onShowChanged}
              data-testid="settings-no-results-changed"
            >
              Show what you changed ({changedCount})
            </Button>
          )}
        </div>
      }
    />
  );
}
