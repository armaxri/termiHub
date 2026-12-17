import { ChevronLeft } from "lucide-react";
import { Input } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ComboboxListNav } from "@/hooks/useComboboxListNav";
import { PICKERS, type PaletteEntry, type PaletteMode } from "./paletteEntry";

/** Props of {@link PaletteSearchField}. */
interface PaletteSearchFieldProps {
  mode: PaletteMode;
  query: string;
  setQuery: (query: string) => void;
  /** Back to the root list, with a fresh query. */
  onBack: () => void;
  inputProps: ComboboxListNav<PaletteEntry>["inputProps"];
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  /** Some entry is listed. */
  expanded: boolean;
}

/** The palette's search field, under a sub-picker's back button. */
export function PaletteSearchField({
  mode,
  query,
  setQuery,
  onBack,
  inputProps,
  onKeyDown,
  expanded,
}: PaletteSearchFieldProps): React.ReactElement {
  return (
    <>
      {mode !== "root" && (
        <button
          type="button"
          className="command-palette__picker"
          onClick={onBack}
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
        {...inputProps}
        onKeyDown={onKeyDown}
        aria-expanded={expanded}
        data-testid="command-palette-input"
      />
    </>
  );
}
