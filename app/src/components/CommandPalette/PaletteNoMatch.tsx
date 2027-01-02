import { Plus, Search } from "lucide-react";
import { HostQueryActionButtons } from "@/components/Sidebar/HostQueryNoResultsActions";
import { Button, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { paletteNoMatchLabel, type PaletteMode } from "./paletteEntry";
import type { PaletteFallbacks } from "./usePaletteFallbacks";
import { hostQueryNoResultsHint, noResultsHint } from "@/utils/searchHighlight";

/** Props of {@link PaletteNoMatch}. */
interface PaletteNoMatchProps {
  mode: PaletteMode;
  query: string;
  fallbacks: PaletteFallbacks;
  /** Empty the search and put focus back in the field (#9474). */
  onClearSearch: () => void;
}

/**
 * What the palette shows when nothing matches: a root search that names a host
 * offers Connect, then Save as new connection, the Connections search's own
 * buttons (#6685, #10100), else a blank new connection (#9223), and the
 * Settings search when it would find something (#6675, #9223); a sub-picker
 * says it has nothing. A search, root or picker, ends with a quiet "Clear
 * search", as the shortcuts overlay's (#9474). Silent for a screen reader: the count region says the
 * same line (#9230).
 */
export function PaletteNoMatch({
  mode,
  query,
  fallbacks,
  onClearSearch,
}: PaletteNoMatchProps): React.ReactElement {
  const {
    offerSettingsSearch,
    offerHostQuery,
    offerBlankConnection,
    connectToHost,
    saveHostAsNew,
    blankConnection,
    searchSettings,
  } = fallbacks;
  const searched = query !== "";
  const rootSearch = mode === "root" && query.trim() !== "";
  // A host is not a word to search with fewer of: say what its buttons do.
  const hint = offerHostQuery ? hostQueryNoResultsHint() : noResultsHint();
  const anyOffer = offerHostQuery || offerSettingsSearch || offerBlankConnection || searched;
  return (
    <EmptyState
      title={paletteNoMatchLabel(mode, query)}
      description={rootSearch ? hint : undefined}
      action={
        anyOffer ? (
          <>
            {offerHostQuery && (
              <HostQueryActionButtons
                query={query}
                onConnect={connectToHost}
                onSaveAsNew={saveHostAsNew}
                testIdPrefix="command-palette-host"
              />
            )}
            {offerSettingsSearch && (
              <Button
                variant={offerHostQuery ? "secondary" : "primary"}
                size="sm"
                icon={<Search size={ICON_SIZE.sm} aria-hidden="true" />}
                onClick={searchSettings}
                data-testid="command-palette-search-settings"
              >
                {`Search settings for “${query.trim()}”`}
              </Button>
            )}
            {offerBlankConnection && (
              <Button
                variant={offerSettingsSearch ? "secondary" : "primary"}
                size="sm"
                icon={<Plus size={ICON_SIZE.sm} aria-hidden="true" />}
                onClick={blankConnection}
                data-testid="command-palette-blank-connection"
              >
                {FIRST_STEP_ACTIONS.newConnection.commandLabel}
              </Button>
            )}
            {searched && (
              <Button
                variant="link"
                size="sm"
                onClick={onClearSearch}
                data-testid="command-palette-clear-search"
              >
                Clear search
              </Button>
            )}
          </>
        ) : undefined
      }
      data-testid="command-palette-empty"
    />
  );
}
