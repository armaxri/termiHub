import type { ConnectionTypeInfo } from "@/services/api";
import { formatComboForDisplay } from "@/services/keybindings";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { favoriteToggleLabel } from "@/utils/connectionFavorites";
import { OpenTabTrail } from "./OpenTabTrail";
import { PaletteTarget } from "./PaletteTarget";
import type { PaletteEntry, PaletteMode } from "./paletteEntry";
import { automationTargetText, openTabHint, tabPlaceText } from "./paletteRowText";

/** The key that opens another session of a connection with an open tab (#7930). */
const NEW_SESSION_KEY = formatComboForDisplay({ key: "Enter", alt: true });

/** What every row's end may need to know of the app. */
export interface PaletteTrailContext {
  mode: PaletteMode;
  /** Where an automation would type, or null without a terminal tab. */
  runTarget: string | null;
  /** Some terminal is open, so the run picker can ask where. */
  anyTerminal: boolean;
  connectionTypes: readonly ConnectionTypeInfo[];
  tabStatusOf: (tab: TerminalTab) => TabStatus | undefined;
}

/** Props of {@link PaletteOptionTrail}. */
interface PaletteOptionTrailProps {
  entry: PaletteEntry;
  context: PaletteTrailContext;
  /** The id of the "Alt+Enter: new session" hint, when the row offers it (#7930). */
  anotherId: string | undefined;
}

/** A saved connection row's end: an open tab's hint, then its type's name. */
function ConnectionTrail({
  entry,
  connectionTypes,
  anotherId,
}: {
  entry: Extract<PaletteEntry, { kind: "connection" }>;
  connectionTypes: readonly ConnectionTypeInfo[];
  anotherId: string | undefined;
}) {
  return (
    <>
      {anotherId && entry.openTab ? (
        <>
          <PaletteTarget text={openTabHint(entry.openTab)} />
          <span
            id={anotherId}
            className="command-palette__accelerator command-palette__another"
            data-testid={`command-palette-another-${entry.key}`}
          >
            {`${NEW_SESSION_KEY}: new session`}
          </span>
        </>
      ) : null}
      <span className="command-palette__type">
        {/* The type's own name ("SSH"), sentence case like the rest (#6183). */}
        {connectionTypes.find((ct) => ct.typeId === entry.connection.config.type)?.displayName ??
          entry.connection.config.type}
      </span>
    </>
  );
}

/** A palette row's end: its shortcut, target line or kind, by the kind of entry. */
export function PaletteOptionTrail({
  entry,
  context,
  anotherId,
}: PaletteOptionTrailProps): React.ReactElement | null {
  switch (entry.kind) {
    case "command":
      return entry.accelerator ? (
        <span className="command-palette__accelerator">{entry.accelerator}</span>
      ) : null;
    case "automation":
      return (
        <>
          <PaletteTarget
            text={automationTargetText(entry, context.runTarget, context.anyTerminal)}
          />
          <span className="command-palette__type">Automation</span>
        </>
      );
    case "broadcast":
    case "broadcast-pick":
      return <span className="command-palette__type">Broadcast</span>;
    case "workspace":
      return <span className="command-palette__type">Workspace</span>;
    case "setting":
      return (
        <>
          <PaletteTarget text={entry.page} />
          <span className="command-palette__type">Setting</span>
        </>
      );
    case "tab":
      return (
        <OpenTabTrail
          place={entry.place}
          status={context.tabStatusOf(entry.place.tab)}
          text={tabPlaceText(entry.place)}
        />
      );
    case "agent-favorite":
      return (
        <PaletteTarget text={`${favoriteToggleLabel(entry.starred)} · On ${entry.agentName}`} />
      );
    case "connection":
      return context.mode === "favorite" ? (
        <PaletteTarget text={favoriteToggleLabel(entry.connection.favorite === true)} />
      ) : (
        <ConnectionTrail
          entry={entry}
          connectionTypes={context.connectionTypes}
          anotherId={anotherId}
        />
      );
  }
}
