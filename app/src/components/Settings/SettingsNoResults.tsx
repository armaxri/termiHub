import { Search } from "lucide-react";
import { HostQueryActionButtons } from "@/components/Sidebar/HostQueryNoResultsActions";
import { usePaletteSearchFinds } from "@/components/CommandPalette/usePaletteSearchFinds";
import { Button, SearchNoMatch } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useHostQueryActions } from "@/hooks/useQuickConnect";
import { hostQueryNoResultsHint, noResultsHint } from "@/utils/searchHighlight";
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
  /** Open the command palette with the search typed in (#9223). */
  onOpenPalette: () => void;
  /** How many settings and shortcuts are changed; the "changed" filter is offered when any (#8912). */
  changedCount?: number;
  /** Show the changed settings and shortcuts. */
  onShowChanged?: () => void;
}

/**
 * What a Settings search that found nothing offers (#7139), each a way to a
 * screen that lists something for it (#10101): the command palette with the
 * search typed in (#9223) when the palette would list something, else, for a
 * host, the palette's own Connect and Save as new connection (#10100); what
 * you changed; then Clear search. No "Browse keyboard shortcuts": the Keyboard
 * search matches names the way this one does, so it would be empty too. The
 * palette's no-results look (`SearchNoMatch`). Silent for a screen reader:
 * the Settings search's own announcement says the same line once (#9230).
 */
export function SettingsNoResults({
  query,
  changedOnly = false,
  onClear,
  onOpenPalette,
  changedCount = 0,
  onShowChanged,
}: SettingsNoResultsProps) {
  const paletteFinds = usePaletteSearchFinds(query, !changedOnly);
  const { hostQuery, connect, saveAsNew } = useHostQueryActions(
    changedOnly || paletteFinds ? "" : query
  );
  const offerChanged = !changedOnly && onShowChanged !== undefined && changedCount > 0;
  const description = changedOnly
    ? "A setting you change shows Reset to default and is listed here."
    : hostQuery
      ? hostQueryNoResultsHint()
      : noResultsHint();
  return (
    <SearchNoMatch
      className="settings-panel__no-results"
      data-testid="settings-no-results"
      title={settingsNoResultsTitle(query)}
      description={description}
      onClear={onClear}
      clearTestId="settings-no-results-clear"
    >
      {paletteFinds || hostQuery || offerChanged ? (
        <>
          {paletteFinds && (
            <Button
              variant="primary"
              size="sm"
              icon={<Search size={ICON_SIZE.sm} aria-hidden="true" />}
              onClick={onOpenPalette}
              data-testid="settings-no-results-palette"
            >
              {`Search the command palette for “${query.trim()}”`}
            </Button>
          )}
          {hostQuery && (
            <HostQueryActionButtons
              query={query}
              onConnect={connect}
              onSaveAsNew={saveAsNew}
              testIdPrefix="settings-no-results-host"
            />
          )}
          {offerChanged && (
            <Button
              variant={paletteFinds || hostQuery ? "secondary" : "primary"}
              size="sm"
              onClick={onShowChanged}
              data-testid="settings-no-results-changed"
            >
              Show what you changed ({changedCount})
            </Button>
          )}
        </>
      ) : undefined}
    </SearchNoMatch>
  );
}
