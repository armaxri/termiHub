import { Plus, Search } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { PICKERS, type PaletteMode } from "./paletteEntry";
import type { PaletteFallbacks } from "./usePaletteFallbacks";
import { noResultsLabel } from "@/utils/searchHighlight";

/** Props of {@link PaletteNoMatch}. */
interface PaletteNoMatchProps {
  mode: PaletteMode;
  query: string;
  fallbacks: PaletteFallbacks;
}

/**
 * What the palette shows when nothing matches: a root search offers a new
 * connection to a host (#6685) and the Settings search (#6675); a sub-picker
 * says it has nothing.
 */
export function PaletteNoMatch({
  mode,
  query,
  fallbacks,
}: PaletteNoMatchProps): React.ReactElement {
  const { offerSettingsSearch, offerNewConnection, newConnection, searchSettings } = fallbacks;
  return (
    <EmptyState
      announce
      title={noResultsLabel(mode === "root" ? "results" : PICKERS[mode].things, query)}
      action={
        offerSettingsSearch ? (
          <>
            {offerNewConnection && (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={ICON_SIZE.sm} aria-hidden="true" />}
                onClick={newConnection}
                data-testid="command-palette-new-connection"
              >
                {`New connection to ${query.trim()}…`}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={<Search size={ICON_SIZE.sm} aria-hidden="true" />}
              onClick={searchSettings}
              data-testid="command-palette-search-settings"
            >
              {`Search settings for “${query.trim()}”`}
            </Button>
          </>
        ) : undefined
      }
      data-testid="command-palette-empty"
    />
  );
}
