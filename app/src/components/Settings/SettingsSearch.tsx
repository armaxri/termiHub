import { forwardRef, useCallback } from "react";
import { SearchInput } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";
import { searchPlaceholder } from "@/utils/searchHighlight";

interface SettingsSearchProps {
  query: string;
  onQueryChange: (query: string) => void;
}

/**
 * The Settings search field. Its ref is the input, so the panel can put focus
 * in it when Settings opens and on Cmd/Ctrl+F (#7174).
 */
export const SettingsSearch = forwardRef<HTMLInputElement, SettingsSearchProps>(
  function SettingsSearch({ query, onQueryChange }, ref) {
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
      </div>
    );
  }
);
