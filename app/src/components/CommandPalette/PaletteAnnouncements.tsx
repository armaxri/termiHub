import {
  disabledReason,
  paletteNoMatchLabel,
  type PaletteEntry,
  type PaletteMode,
  wayOnOf,
} from "./paletteEntry";
import { wayOnHint } from "./paletteRowText";

/** Props of {@link PaletteAnnouncements}. */
interface PaletteAnnouncementsProps {
  /** How many entries are listed. */
  count: number;
  /** The list on show, for the no-results line. */
  mode: PaletteMode;
  /** What was typed, for the no-results line. */
  query: string;
  /** The highlighted entry, if any. */
  activeEntry: PaletteEntry | undefined;
}

/**
 * What a screen reader hears as the list changes: the count (#6158), or at
 * zero the no-results line, said once here while the empty state stays silent
 * (#9230), and why the highlighted entry does nothing, when it does nothing
 * (#6478), with what Enter does instead when it has a known fix (#10258).
 */
export function PaletteAnnouncements({
  count,
  mode,
  query,
  activeEntry,
}: PaletteAnnouncementsProps): React.ReactElement {
  // Arrowing onto an entry that does nothing says why (#6478).
  const activeReason = activeEntry ? disabledReason(activeEntry) : undefined;
  // …and what Enter does instead, when it has a known fix (#10258).
  const wayOn = wayOnOf(activeEntry);
  const activeWayOn = wayOn ? ` ${wayOnHint(wayOn)}` : "";
  return (
    <>
      {/* The count, for a screen reader (#6158). */}
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="command-palette-count"
      >
        {count === 0
          ? paletteNoMatchLabel(mode, query)
          : count === 1
            ? "1 result"
            : `${count} results`}
      </span>
      {/* Why the highlighted entry does nothing, for a screen reader (#6478). */}
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        data-testid="command-palette-unavailable"
      >
        {activeEntry && activeReason ? `${activeEntry.label}: ${activeReason}${activeWayOn}` : ""}
      </span>
    </>
  );
}
