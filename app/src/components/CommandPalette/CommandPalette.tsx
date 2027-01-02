import { useCallback, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { Modal } from "@/components/ui";
import "./CommandPalette.css";
import { usePaletteEntries } from "./usePaletteEntries";
import { usePaletteActivate } from "./usePaletteActivate";
import { usePaletteFallbacks } from "./usePaletteFallbacks";
import { usePaletteKeyboard } from "./usePaletteKeyboard";
import { usePaletteQuery, usePaletteSections } from "./usePaletteQuery";
import { PaletteSearchField } from "./PaletteSearchField";
import { PaletteAnnouncements } from "./PaletteAnnouncements";
import { PaletteList } from "./PaletteList";
import { PaletteNoMatch } from "./PaletteNoMatch";
import { usePaletteRecentRows } from "./usePaletteRecentRows";
import type { PaletteEntry } from "./paletteEntry";
import type { RowMenuSpec } from "./PaletteOption";

/**
 * Command palette (Cmd/Ctrl+P): a keyboard-first modal that fuzzy-matches both
 * application commands and saved connections in one ranked list. Enter runs the
 * highlighted command or connects the highlighted connection; Arrow keys move
 * the selection and Esc closes (via the shared Modal).
 *
 * Composed from the shared {@link Modal} + {@link SearchInput} primitives; matching is
 * delegated to `match-sorter`. Connecting reuses {@link useConnectSavedConnection}
 * so the palette shares the sidebar's exact credential flow.
 *
 * An automation's row starts with its name and ends with what Enter does and where ("Run in
 * prod-web", #6700); without a terminal the run picker asks where. While broadcasting, a "Run
 * automation on broadcast group" entry (#3430) opens a sub-picker; the chosen automation runs on
 * the group's connected terminals. Every run goes through `runAutomation`. Backspace on an empty
 * picker query returns to the root list.
 *
 * A search also finds settings, ranked in with the rest (#6675). A search
 * that finds nothing offers a new SSH connection to it when it reads as a host
 * (`db01.example.com`, `user@10.0.0.5:2222`, #6685), else a blank new
 * connection, and the Settings search only when Settings would find
 * something the palette did not (#9223); Enter takes the first offer.
 *
 * A "Recent" row has the shared row menu (#9780): "Remove from history"
 * (Delete on the highlighted row too) and "Clear history…", as Recent
 * sessions' rows and toolbar have.
 */
export function CommandPalette(): React.ReactElement {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const paletteQuery = usePaletteQuery(open);
  const { query, setQuery, mode, setMode, escapeGoesBack, goBack } = paletteQuery;
  const { serviceActionsOf, openServiceActions } = paletteQuery;
  const { entries, runTarget } = usePaletteEntries(mode, open, serviceActionsOf);
  const { activate, insecureFtpDialog } = usePaletteActivate({
    mode,
    entries,
    runTarget,
    setMode,
    setQuery,
    openServiceActions,
  });
  const { sections, results } = usePaletteSections(entries, paletteQuery);
  const fallbacks = usePaletteFallbacks(mode, query);
  const inputRef = useRef<HTMLInputElement>(null);
  // "Clear search" on no match (#9474): the field's clear button does the same.
  const clearSearch = useCallback(() => {
    setQuery("");
    inputRef.current?.focus();
  }, [setQuery]);
  // Recent's rows are removed and the list cleared as Recent sessions' are (#9780).
  const recentRows = usePaletteRecentRows(sections);
  const { nav, handleInputKeyDown } = usePaletteKeyboard({
    open,
    mode,
    query,
    setMode,
    results,
    activate,
    fallbacks,
    recentRows,
  });
  const { keys: recentKeySet, menuOf: recentMenuOf } = recentRows;
  const menuOf = useCallback(
    (entry: PaletteEntry): RowMenuSpec | undefined =>
      recentKeySet.has(entry.key)
        ? {
            items: recentMenuOf(entry),
            // The field holds the palette's focus; a closed menu hands it back.
            onCloseAutoFocus: (event) => {
              event.preventDefault();
              inputRef.current?.focus();
            },
          }
        : undefined,
    [recentKeySet, recentMenuOf]
  );

  return (
    <>
      {insecureFtpDialog}
      {recentRows.dialog}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Command palette"
        description="Fuzzy-find and run a command or connect to a saved connection"
        size="lg"
        // Top-anchored, so the search field stays put while the list narrows (#8733).
        anchor="top"
        onEscapeKeyDown={(event) => {
          // Esc in a sub-picker entered from the root list goes back to it (#8733).
          if (!escapeGoesBack) return;
          event.preventDefault();
          goBack();
        }}
        hideClose
        data-testid="command-palette"
      >
        <div className="command-palette">
          <PaletteSearchField
            inputRef={inputRef}
            mode={mode}
            query={query}
            setQuery={setQuery}
            onBack={goBack}
            escapeGoesBack={escapeGoesBack}
            inputProps={nav.inputProps}
            onKeyDown={handleInputKeyDown}
            expanded={results.length > 0}
          />
          <PaletteAnnouncements
            count={results.length}
            mode={mode}
            query={query}
            activeEntry={nav.activeItem}
          />
          {results.length === 0 ? (
            <PaletteNoMatch
              mode={mode}
              query={query}
              fallbacks={fallbacks}
              onClearSearch={clearSearch}
            />
          ) : (
            <PaletteList
              sections={sections}
              nav={nav}
              mode={mode}
              runTarget={runTarget}
              activate={activate}
              menuOf={menuOf}
            />
          )}
        </div>
      </Modal>
    </>
  );
}
