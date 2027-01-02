import type { ConnectionTypeInfo } from "@/services/api";
import { formatComboForDisplay } from "@/services/keybindings";
import type { TerminalTab } from "@/types/terminal";
import type { TabMark } from "@/utils/tabStatus";
import type { TabActivity } from "@/components/Terminal/tabActivity";
import { favoriteToggleLabel } from "@/utils/connectionFavorites";
import { connectionTypeName } from "@/utils/connectionTypeDisplayName";
import { AGENT_ROW_ACTIONS } from "@/components/Sidebar/AgentNode/agentRowAction";
import { automationHotkeyTexts } from "@/components/AutomationSidebar/automationRowInfo";
import { t, tf } from "@/i18n/catalog";
import { OpenTabTrail } from "./OpenTabTrail";
import { PALETTE_TRAIL_SEPARATOR, PaletteTrail } from "./PaletteTrail";
import { wayOnOf, type PaletteEntry, type PaletteMode } from "./paletteEntry";
import { automationTargetText, openTabHint, tabPlaceText, wayOnHint } from "./paletteRowText";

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
  tabStatusOf: (tab: TerminalTab) => TabMark | undefined;
  /** Output or a bell an open tab got while not shown (#8360). Omitted: none. */
  tabActivityOf?: (tab: TerminalTab) => TabActivity | undefined;
}

/** Props of {@link PaletteOptionTrail}. */
interface PaletteOptionTrailProps {
  entry: PaletteEntry;
  context: PaletteTrailContext;
  /** The id of the "Alt+Enter: new session" hint, when the row offers it (#7930). */
  anotherId: string | undefined;
  /** The id of a blocked row's "Enter: open settings" hint (#10258). */
  wayOnId?: string;
}

/**
 * What Enter does on a blocked command with a known fix (#10258), where its
 * key would be: the key does nothing there either. Always shown, so the fix
 * is seen without hovering.
 */
function WayOnHint({ id, entryKey, text }: { id: string; entryKey: string; text: string }) {
  return (
    <span
      id={id}
      className="command-palette__accelerator command-palette__way-on"
      data-testid={`command-palette-way-on-${entryKey}`}
    >
      {text}
    </span>
  );
}

/**
 * What kind of thing an agent's or a service's action row acts on, at its end
 * after the action ("Shop · Start · Service", #8737), as the agent's own row.
 */
function subjectKind(entry: Extract<PaletteEntry, { kind: "command" }>): string | undefined {
  if (!entry.does) return undefined;
  if (entry.service) return t("service.palette.kind");
  return entry.agent ? t("agent.palette.kind") : undefined;
}

/**
 * The Alt+Enter hint of a row with a second action: "Alt+Enter: new session"
 * on a connection with an open tab (#7930), "Alt+Enter: more actions" on a
 * service (#10108).
 */
function NewSessionHint({
  id,
  entryKey,
  text = `${NEW_SESSION_KEY}: new session`,
}: {
  id: string;
  entryKey: string;
  text?: string;
}) {
  return (
    <span
      id={id}
      className="command-palette__accelerator command-palette__another"
      data-testid={`command-palette-another-${entryKey}`}
    >
      {text}
    </span>
  );
}

/**
 * A saved connection row's end, here or on an agent (#9224): an open tab's
 * hint, the agent it opens on, its type's name, then Alt+Enter.
 */
function ConnectionTrail({
  entry,
  kind,
  on,
  anotherId,
}: {
  entry: Extract<PaletteEntry, { kind: "connection" | "agent-connection" }>;
  kind: string;
  /** "On <agent>", for a connection saved on an agent. */
  on?: string;
  anotherId: string | undefined;
}) {
  const openTab = anotherId ? entry.openTab : null;
  const target = [openTab ? openTabHint(openTab) : null, on ?? null]
    .filter((part): part is string => !!part)
    .join(PALETTE_TRAIL_SEPARATOR);
  return (
    <PaletteTrail
      target={target || undefined}
      kind={kind}
      accelerator={
        openTab && anotherId ? <NewSessionHint id={anotherId} entryKey={entry.key} /> : null
      }
    />
  );
}

/**
 * A palette row's end: its target, kind and shortcut, by the kind of entry.
 * Every kind goes through {@link PaletteTrail}, so each separates the same way
 * (#8083).
 */
export function PaletteOptionTrail({
  entry,
  context,
  anotherId,
  wayOnId,
}: PaletteOptionTrailProps): React.ReactElement {
  switch (entry.kind) {
    case "command": {
      const wayOn = wayOnOf(entry);
      return (
        <PaletteTrail
          target={entry.does}
          kind={subjectKind(entry)}
          accelerator={
            wayOn && wayOnId ? (
              <WayOnHint id={wayOnId} entryKey={entry.key} text={wayOnHint(wayOn)} />
            ) : anotherId && entry.moreActions ? (
              // A service's other actions, as a connection's other session (#10108).
              <NewSessionHint
                id={anotherId}
                entryKey={entry.key}
                text={tf("service.palette.moreActions", { key: NEW_SESSION_KEY })}
              />
            ) : entry.accelerator ? (
              <span className="command-palette__accelerator">{entry.accelerator}</span>
            ) : null
          }
        />
      );
    }
    case "automation": {
      // Its hotkey where a command shows its key, in the same words (#9776).
      const [hotkey] = automationHotkeyTexts(entry.automation);
      return (
        <PaletteTrail
          target={automationTargetText(entry, context.runTarget, context.anyTerminal)}
          kind="Automation"
          accelerator={
            hotkey ? (
              <span
                className="command-palette__accelerator"
                data-testid={`command-palette-hotkey-${entry.key}`}
              >
                {hotkey}
              </span>
            ) : null
          }
        />
      );
    }
    case "broadcast":
    case "broadcast-pick":
      return <PaletteTrail kind="Broadcast" />;
    case "workspace":
      // Alt+Enter opens it in a new window, keeping the open tabs (#9152).
      return (
        <PaletteTrail
          kind="Workspace"
          accelerator={
            anotherId ? (
              <span
                id={anotherId}
                className="command-palette__accelerator command-palette__another"
                data-testid={`command-palette-another-${entry.key}`}
              >
                {tf("workspace.palette.newWindow", { key: NEW_SESSION_KEY })}
              </span>
            ) : null
          }
        />
      );
    case "setting":
      return <PaletteTrail target={entry.page} kind="Setting" />;
    case "tab":
      return (
        <OpenTabTrail
          place={entry.place}
          mark={context.tabStatusOf(entry.place.tab)}
          activity={context.tabActivityOf?.(entry.place.tab)}
          text={tabPlaceText(entry.place)}
        />
      );
    case "agent-favorite":
      return (
        <PaletteTrail
          target={`${favoriteToggleLabel(entry.starred)}${PALETTE_TRAIL_SEPARATOR}On ${entry.agentName}`}
        />
      );
    case "agent":
      // Its state, then what Enter does: the row's hover action (#8516). One
      // that offers none says its state in the reason slot instead (#9091).
      return (
        <PaletteTrail
          target={
            entry.action
              ? [entry.state, AGENT_ROW_ACTIONS[entry.action].label].join(PALETTE_TRAIL_SEPARATOR)
              : undefined
          }
          kind={t("agent.palette.kind")}
        />
      );
    case "agent-connection":
      // As a saved connection (#9224): its open tab, the agent it opens on,
      // then its type (#8516) and Alt+Enter.
      return (
        <ConnectionTrail
          entry={entry}
          kind={connectionTypeName(context.connectionTypes, entry.details.sessionType)}
          on={tf("agent.palette.on", { agent: entry.agentName })}
          anotherId={anotherId}
        />
      );
    case "connection":
      return context.mode === "favorite" ? (
        <PaletteTrail target={favoriteToggleLabel(entry.connection.favorite === true)} />
      ) : (
        <ConnectionTrail
          entry={entry}
          kind={connectionTypeName(context.connectionTypes, entry.connection.config.type)}
          anotherId={anotherId}
        />
      );
  }
}
