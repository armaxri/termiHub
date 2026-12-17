import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, Search, Plus } from "lucide-react";
import { collectLiveTabs, useAppStore } from "@/store/appStore";
import { Modal, Input, EmptyState, Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./CommandPalette.css";
import { useOpenTabStatus } from "./useOpenTabStatus";
import { paletteRecents } from "./paletteRecents";
import { usePaletteEntries } from "./usePaletteEntries";
import { usePaletteActivate } from "./usePaletteActivate";
import { usePaletteFallbacks } from "./usePaletteFallbacks";
import { usePaletteKeyboard } from "./usePaletteKeyboard";
import { emptyQuerySections, searchSections } from "./paletteRanking";
import { PaletteOption } from "./PaletteOption";
import type { PaletteTrailContext } from "./PaletteOptionTrail";
import {
  LIST_ID,
  PICKERS,
  disabledReason,
  type PaletteEntry,
  type PaletteMode,
  type PaletteSection,
} from "./paletteEntry";

/**
 * Command palette (Cmd/Ctrl+P): a keyboard-first modal that fuzzy-matches both
 * application commands and saved connections in one ranked list. Enter runs the
 * highlighted command or connects the highlighted connection; Arrow keys move
 * the selection and Esc closes (via the shared Modal).
 *
 * Composed from the shared {@link Modal} + {@link Input} primitives; matching is
 * delegated to `match-sorter`. Connecting reuses {@link useConnectSavedConnection}
 * so the palette shares the sidebar's exact credential flow.
 *
 * An automation's row starts with its name and ends with what Enter does and where ("Run in
 * prod-web", #6700); without a terminal the run picker asks where. While broadcasting, a "Run
 * automation on broadcast group" entry (#3430) opens a sub-picker; the chosen automation runs on
 * the group's connected terminals. Every run goes through `runAutomation`. Backspace on an empty
 * picker query returns to the root list.
 *
 * A search also finds settings, listed last (#6675); a search that finds
 * nothing offers to search Settings for it, on a button and on Enter. When
 * that search reads as a host (`db01.example.com`, `user@10.0.0.5:2222`), a
 * new SSH connection to it is offered first, and Enter takes it (#6685).
 */
export function CommandPalette(): React.ReactElement {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  // "asks where" needs something to choose from.
  const anyTerminal = useAppStore((s) =>
    collectLiveTabs(s).some((tab) => tab.contentType === "terminal")
  );
  const tabStatusOf = useOpenTabStatus();
  const startPicker = useAppStore((s) => s.commandPalettePicker);

  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<PaletteMode>("root");
  // What was picked lately (#6478), kept in settings and shared by every window
  // (#6676); read each time the palette opens.
  const [recentKeys, setRecentKeys] = useState<readonly string[]>(paletteRecents);
  const { entries, runTarget } = usePaletteEntries(mode, open);
  const { activate, insecureFtpDialog } = usePaletteActivate({
    mode,
    entries,
    runTarget,
    setMode,
    setQuery,
  });

  // Ranked results. An empty root query lists every entry in labelled parts,
  // what was picked lately first (#6478); a sub-picker lists its own in order.
  const sections = useMemo<PaletteSection[]>(() => {
    if (query.trim() !== "") return searchSections(entries, query);
    if (mode !== "root") return [{ id: "results", label: null, entries }];
    return emptyQuerySections(entries, recentKeys);
  }, [entries, query, mode, recentKeys]);
  const results = useMemo(() => sections.flatMap((section) => section.entries), [sections]);

  // Reset the query (and, via the nav hook's reset key, the selection) each
  // time the palette opens.
  // "Go to tab…" opens it on the open tabs (#7930).
  useEffect(() => {
    if (open) {
      setQuery("");
      setMode(startPicker ?? "root");
      setRecentKeys(paletteRecents());
    }
  }, [open, startPicker]);

  const fallbacks = usePaletteFallbacks(mode, query);
  const { offerSettingsSearch, offerNewConnection, searchSettings, newConnection } = fallbacks;
  const { nav, handleInputKeyDown } = usePaletteKeyboard({
    open,
    mode,
    query,
    setMode,
    results,
    activate,
    fallbacks,
  });

  // Arrowing onto an entry that does nothing says why (#6478).
  const activeEntry = nav.activeIndex >= 0 ? results[nav.activeIndex] : undefined;
  const activeReason = activeEntry ? disabledReason(activeEntry) : undefined;

  const trailContext: PaletteTrailContext = {
    mode,
    runTarget,
    anyTerminal,
    connectionTypes,
    tabStatusOf,
  };
  const renderOption = (entry: PaletteEntry, index: number) => (
    <PaletteOption
      key={entry.key}
      entry={entry}
      optionProps={nav.getOptionProps(index)}
      active={index === nav.activeIndex}
      context={trailContext}
      activate={activate}
    />
  );

  return (
    <>
      {insecureFtpDialog}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Command palette"
        description="Fuzzy-find and run a command or connect to a saved connection"
        size="lg"
        hideClose
        data-testid="command-palette"
      >
        <div className="command-palette">
          {mode !== "root" && (
            <button
              type="button"
              className="command-palette__picker"
              onClick={() => {
                setMode("root");
                setQuery("");
              }}
              title="Back to commands (Backspace)"
              data-testid="command-palette-picker"
            >
              <ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />
              {PICKERS[mode].title}
            </button>
          )}
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "root"
                ? "Type a command, connection, tab or setting…"
                : PICKERS[mode].placeholder
            }
            aria-label="Command or connection search"
            {...nav.inputProps}
            onKeyDown={handleInputKeyDown}
            aria-expanded={results.length > 0}
            data-testid="command-palette-input"
          />
          {/* The count, for a screen reader (#6158). */}
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            data-testid="command-palette-count"
          >
            {results.length === 1 ? "1 result" : `${results.length} results`}
          </span>
          {/* Why the highlighted entry does nothing, for a screen reader (#6478). */}
          <span
            className="sr-only"
            role="status"
            aria-live="polite"
            data-testid="command-palette-unavailable"
          >
            {activeEntry && activeReason ? `${activeEntry.label}: ${activeReason}` : ""}
          </span>
          {results.length === 0 ? (
            <EmptyState
              title={mode === "root" ? `Nothing matches “${query.trim()}”.` : PICKERS[mode].empty}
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
          ) : (
            <ul
              {...nav.listboxProps}
              className="command-palette__list"
              aria-label="Commands and connections"
            >
              {sections.map((section, sectionIndex) => {
                const offset = sections
                  .slice(0, sectionIndex)
                  .reduce((sum, previous) => sum + previous.entries.length, 0);
                const options = section.entries.map((entry, i) => renderOption(entry, offset + i));
                if (section.label === null) return options;
                const labelId = `${LIST_ID}-section-${section.id}`;
                return (
                  <li key={section.id} role="none" className="command-palette__section">
                    <div
                      id={labelId}
                      className="ui-section-label command-palette__section-label"
                      data-testid={`command-palette-section-${section.id}`}
                    >
                      {section.label}
                    </div>
                    <ul role="group" aria-labelledby={labelId} className="command-palette__group">
                      {options}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>
    </>
  );
}
