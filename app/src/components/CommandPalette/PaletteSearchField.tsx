import { ChevronLeft } from "lucide-react";
import { Button, SearchInput } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { searchPlaceholder } from "@/utils/searchHighlight";
import type { ComboboxListNav } from "@/hooks/useComboboxListNav";
import { PICKERS, type PaletteEntry, type PaletteMode } from "./paletteEntry";

/** Props of {@link PaletteSearchField}. */
interface PaletteSearchFieldProps {
  /** The field, so the palette can put focus back in it (#9474). */
  inputRef: React.RefObject<HTMLInputElement>;
  mode: PaletteMode;
  query: string;
  setQuery: (query: string) => void;
  /** Back to the root list, with a fresh query. */
  onBack: () => void;
  /** Whether Esc goes back too (#8733); its key is shown on the back button. */
  escapeGoesBack: boolean;
  inputProps: ComboboxListNav<PaletteEntry>["inputProps"];
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  /** Some entry is listed. */
  expanded: boolean;
}

/**
 * The back button's tooltip (#9779): where it goes and the key that goes
 * there too, "Back to commands (Esc)", or "(Backspace)" when Esc closes the
 * palette instead (#8733).
 */
function backTooltip(escapeGoesBack: boolean): string {
  return `Back to commands (${escapeGoesBack ? "Esc" : "Backspace"})`;
}

/**
 * The palette's search field, under a sub-picker's back button: the shared
 * {@link SearchInput} (#9474), as the shortcuts overlay's, keeping the
 * combobox ARIA and keys. Its clear button empties the query and keeps focus
 * in the field; on an empty field Backspace still goes back from a sub-picker.
 */
export function PaletteSearchField({
  inputRef,
  mode,
  query,
  setQuery,
  onBack,
  escapeGoesBack,
  inputProps,
  onKeyDown,
  expanded,
}: PaletteSearchFieldProps): React.ReactElement {
  // "Search <things>", as every search field (#8578); a picker's purpose is on
  // its back button above the field.
  const placeholder = searchPlaceholder(
    mode === "root" ? "commands, connections, tabs and settings" : PICKERS[mode].things
  );
  return (
    <>
      {mode !== "root" && (
        // The shared ghost Button with the shared Tooltip (#9779), naming the
        // key that goes back: Esc, or Backspace when Esc closes the palette.
        <Button
          variant="ghost"
          size="sm"
          className="command-palette__picker"
          icon={<ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />}
          onClick={onBack}
          tooltip={backTooltip(escapeGoesBack)}
          tooltipSide="bottom"
          data-testid="command-palette-picker"
        >
          {PICKERS[mode].title}
          {escapeGoesBack && (
            <span
              className="command-palette__accelerator"
              aria-hidden="true"
              data-testid="command-palette-picker-key"
            >
              Esc
            </span>
          )}
        </Button>
      )}
      <SearchInput
        ref={inputRef}
        autoFocus
        value={query}
        onValueChange={(value) => {
          setQuery(value);
          // The clear button took focus; it goes back to the field (#9474).
          if (value === "") inputRef.current?.focus();
        }}
        clearLabel="Clear search"
        clearTestId="command-palette-clear"
        placeholder={placeholder}
        aria-label="Command or connection search"
        {...inputProps}
        onKeyDown={onKeyDown}
        aria-expanded={expanded}
        data-testid="command-palette-input"
      />
    </>
  );
}
