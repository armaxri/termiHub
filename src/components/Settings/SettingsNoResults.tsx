import { Button, EmptyState } from "@/components/ui";

/** Props for {@link SettingsNoResults}. */
export interface SettingsNoResultsProps {
  /** The search as typed. */
  query: string;
  /** Empty the search box. */
  onClear: () => void;
  /** Open Settings ▸ Keyboard (unfiltered: nothing there matched either). */
  onBrowseShortcuts: () => void;
  /** Open the command palette, which also finds commands and connections. */
  onOpenPalette: () => void;
}

/**
 * What a Settings search that found nothing offers (#7139): clear it, browse
 * the keyboard shortcuts, or look in the command palette, instead of a dead end.
 */
export function SettingsNoResults({
  query,
  onClear,
  onBrowseShortcuts,
  onOpenPalette,
}: SettingsNoResultsProps) {
  return (
    <EmptyState
      variant="panel"
      className="settings-panel__no-results"
      data-testid="settings-no-results"
      title={`No settings or shortcuts match “${query.trim()}”.`}
      description="Try fewer or other words, or look for it elsewhere."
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
        </div>
      }
    />
  );
}
