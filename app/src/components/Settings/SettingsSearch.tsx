import { forwardRef, useCallback } from "react";
import { Chip, SearchInput } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";
import { searchPlaceholder } from "@/utils/searchHighlight";

interface SettingsSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
  /** How many settings and shortcuts differ from their default (#8912). */
  changedCount: number;
  /** Whether the search is the "changed" filter. */
  changedActive: boolean;
  /** Turn the "changed" filter on or off. */
  onChangedToggle: (on: boolean) => void;
}

/**
 * The Settings search field. Its ref is the input, so the panel can put focus
 * in it when Settings opens and on Cmd/Ctrl+F (#7174). The Changed chip at its
 * end runs the "changed" filter and says how much is changed (#8912).
 */
export const SettingsSearch = forwardRef<HTMLInputElement, SettingsSearchProps>(
  function SettingsSearch(
    { query, onQueryChange, changedCount, changedActive, onChangedToggle },
    ref
  ) {
    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if (isImeComposing(e)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onQueryChange("");
        }
      },
      [onQueryChange]
    );

    return (
      <div className="settings-search" data-testid="settings-search-bar">
        <SearchInput
          ref={ref}
          value={query}
          onValueChange={onQueryChange}
          onKeyDown={handleKeyDown}
          placeholder={searchPlaceholder("settings")}
          aria-label={searchPlaceholder("settings")}
          aria-keyshortcuts="Control+F Meta+F"
          clearLabel="Clear search"
          data-testid="settings-search-input"
        />
        <Chip
          label={`Changed · ${changedCount}`}
          pressed={changedActive}
          onPressedChange={onChangedToggle}
          data-testid="settings-changed-chip"
        />
      </div>
    );
  }
);
