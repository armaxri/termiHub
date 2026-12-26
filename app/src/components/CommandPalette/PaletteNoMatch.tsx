import { Plus, Search } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { paletteNoMatchLabel, type PaletteMode } from "./paletteEntry";
import type { PaletteFallbacks } from "./usePaletteFallbacks";
import { noResultsHint } from "@/utils/searchHighlight";

/** Props of {@link PaletteNoMatch}. */
interface PaletteNoMatchProps {
  mode: PaletteMode;
  query: string;
  fallbacks: PaletteFallbacks;
}

/**
 * What the palette shows when nothing matches: a root search offers a new
 * connection to a host (#6685), else a blank new connection (#9223), and the
 * Settings search when it would find something (#6675, #9223); a sub-picker
 * says it has nothing. Silent for a screen reader: the count region says the
 * same line (#9230).
 */
export function PaletteNoMatch({
  mode,
  query,
  fallbacks,
}: PaletteNoMatchProps): React.ReactElement {
  const {
    offerSettingsSearch,
    offerNewConnection,
    offerBlankConnection,
    newConnection,
    blankConnection,
    searchSettings,
  } = fallbacks;
  const anyOffer = offerNewConnection || offerSettingsSearch || offerBlankConnection;
  return (
    <EmptyState
      title={paletteNoMatchLabel(mode, query)}
      description={mode === "root" && query.trim() !== "" ? noResultsHint() : undefined}
      action={
        anyOffer ? (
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
            {offerSettingsSearch && (
              <Button
                variant={offerNewConnection ? "secondary" : "primary"}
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
          </>
        ) : undefined
      }
      data-testid="command-palette-empty"
    />
  );
}
