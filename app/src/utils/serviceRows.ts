/**
 * The rows of the Services sidebar (#6028): which services it shows, in which
 * groups and in which order. Pure, so every rule is a table test.
 */
import {
  offlineAgentOf,
  serviceFails,
  type ServiceHealth,
  type ServiceKind,
  type ServiceModel,
} from "@/utils/serviceModel";
import { t, tf } from "@/i18n/catalog";
import { compareNames } from "@/utils/locale";
import { itemMatchesQuery } from "@/hooks/useListFilter";

/** A service of the list; a chained hop (#2597) goes with its parent. */
export interface ServiceEntry {
  model: ServiceModel;
  /** Set on a hop: the tunnel it hangs on. */
  parentId?: string;
  /** What the search looks at besides the model. */
  texts: readonly (string | undefined)[];
}

/**
 * A service's name where it stands alone, out of its list (#8500, #8789): a
 * hop, which its row shows under its parent as "On this computer", is named
 * after that parent, "Shop database (hop on this computer)", as the Quit
 * dialog names it. Stop all, Open connections and the palette all use it.
 */
export function standaloneServiceName(
  model: Pick<ServiceModel, "name">,
  parent: Pick<ServiceModel, "name"> | undefined
): string {
  return parent && model.name === t("service.chain.hopName")
    ? tf("service.chain.hopFullName", { parent: parent.name })
    : model.name;
}

/** Each entry's {@link standaloneServiceName}, by its model's id. */
export function standaloneServiceNames(entries: readonly ServiceEntry[]): Map<string, string> {
  const byId = new Map(entries.map(({ model }) => [model.id, model]));
  return new Map(
    entries.map(({ model, parentId }) => [
      model.id,
      standaloneServiceName(model, parentId === undefined ? undefined : byId.get(parentId)),
    ])
  );
}

/** What a group's line says: its services, whether or not they are shown. */
interface Group {
  /** Tells it from the others, and is what the user closes. */
  id: string;
  open: boolean;
  models: readonly ServiceModel[];
  /** How many of them a "Show only" chip left shown (#8570); not for a search alone. */
  shown?: number;
}

export interface GroupRow extends Group {
  type: "group";
  kind: ServiceKind;
}

/**
 * The line of an agent that is offline and has several services of one kind
 * (#9279): a folder-like row inside that kind's group, which the user opens
 * and closes as any group. Its id, `agent <agentId>`, is the same in both
 * groups, so closing the agent closes it in both.
 */
export interface AgentRow extends Group {
  type: "agent";
  /** The group it stands in. */
  kind: ServiceKind;
  agentId: string;
  name: string;
}

export interface EntryRow {
  type: "service";
  entry: ServiceEntry;
  /** It is the service that runs on the offline agent of its line (not its hop). */
  underAgent: boolean;
  /** It stands in the section of this offline agent, a level deeper (#9279). */
  inAgent?: string;
  /** The folder of its group it shows in; absent or `null` at the group's top (#9278). */
  folderId?: string | null;
}

export type ServiceRow = GroupRow | AgentRow | EntryRow;

export interface ServiceRowsInput {
  /** A hop right after its parent. */
  entries: readonly ServiceEntry[];
  query: string;
  only: ServiceHealth | null;
  /** The groups the user closed, by id. */
  closed: ReadonlySet<string>;
  /**
   * The order on screen, by row key, while the pointer or the focus is in the
   * list: a row must not move away from under it.
   */
  held?: readonly string[] | null;
}

/** The groups, in the order they always have. */
export const SERVICE_GROUPS: readonly ServiceKind[] = ["tunnel", "fileServer"];

/** The id of an offline agent's section, the same in every group (#9279). */
export function agentGroupId(agentId: string): string {
  return `agent ${agentId}`;
}

/** The agent of an {@link agentGroupId}, else none: the id of a kind group. */
export function agentOfGroupId(id: string): string | undefined {
  return id.startsWith("agent ") ? id.slice("agent ".length) : undefined;
}

/** How deep a service row stands below its group's line, 2 at the top (#9279). */
export function serviceRowLevel(row: EntryRow): number {
  return 2 + (row.inAgent !== undefined ? 1 : 0) + (row.entry.parentId !== undefined ? 1 : 0);
}

/** What stands and moves together: a service, or a chained pair. */
type Unit = readonly ServiceEntry[];

function unitsOf(entries: readonly ServiceEntry[]): Unit[] {
  const units: ServiceEntry[][] = [];
  for (const entry of entries) {
    const last = units[units.length - 1];
    if (entry.parentId !== undefined && last?.[0].model.id === entry.parentId) last.push(entry);
    else units.push([entry]);
  }
  return units;
}

/**
 * What the search looks at in a service (#8570): its name first, then what its
 * row and tooltip say. A row matched on another text shows it under its name.
 */
export const serviceSearchFields = ({ model, texts }: ServiceEntry): (string | undefined)[] => [
  model.name,
  model.description,
  model.what,
  model.technical,
  model.machine,
  model.stateLabel,
  model.address?.copy,
  ...texts,
];

/**
 * How soon a service needs a look, the lowest first (#8420, #8499): 0 it
 * failed, its state is not known or it waits for the user; 1 it runs but does
 * not work; 2 it does not need one.
 */
export type LookRank = 0 | 1 | 2;

/** The {@link LookRank} of `model`: what Services and Open connections sort by. */
export function lookRank({ health, nextSteps }: ServiceModel): LookRank {
  if (health === "error" || health === "notKnown" || (health === "waiting" && nextSteps.length > 0))
    return 0;
  return serviceFails({ health }) ? 1 : 2;
}

/** Whether the user is needed, or cannot tell whether: these come first. */
export function needsLook(model: ServiceModel): boolean {
  return lookRank(model) < 2;
}

/** What needs a look first, each part in the user's order (#9278); `held` keeps what is on screen. */
function ordered(units: readonly Unit[], held: readonly string[] | null | undefined): Unit[] {
  if (held) {
    const at = (unit: Unit) => {
      const index = held.indexOf(unit[0].model.id);
      return index < 0 ? held.length : index;
    };
    return [...units].sort((a, b) => at(a) - at(b));
  }
  const rank = (unit: Unit) => Math.min(...unit.map(({ model }) => lookRank(model)));
  // Stable: within a rank the units keep the stored order they came in.
  return [...units].sort((a, b) => rank(a) - rank(b));
}

/** The filter that applies: a number that is gone shows all rows again. */
export function activeFilter(
  entries: readonly ServiceEntry[],
  only: ServiceHealth | null
): Exclude<ServiceHealth, "quiet"> | null {
  if (only === "quiet") return null;
  return entries.some(({ model }) => model.health === only) ? only : null;
}

/** The rows to show; none when nothing is left. */
export function serviceRows({
  entries,
  query,
  only,
  closed,
  held,
}: ServiceRowsInput): ServiceRow[] {
  const searching = query.trim() !== "";
  const filter = activeFilter(entries, only);
  const asked = searching || filter !== null;
  const matches = (unit: Unit) =>
    (filter === null || unit.some((entry) => entry.model.health === filter)) &&
    (!searching ||
      unit.some((entry) => itemMatchesQuery(entry, serviceSearchFields, query.trim())));

  const units = unitsOf(entries);
  // The agents that are offline: one of their services asks to connect them.
  const offline = new Set(units.flatMap((unit) => offlineAgentOf(unit[0].model) ?? []));

  /** What the line of a group and its rows need; none when it shows nothing. */
  const group = (id: string, own: readonly Unit[]): { line: Group; shown: Unit[] } | undefined => {
    const shown = own.filter(matches);
    if (shown.length === 0) return undefined;
    const models = own.flat().map((entry) => entry.model);
    const line: Group = {
      id,
      // What was asked for is shown, also in a closed group.
      open: asked || !closed.has(id),
      models,
      // A "Show only" chip says how many of the group it left (#8570); a
      // search says its count once, beside the field.
      ...(filter !== null ? { shown: shown.flat().length } : {}),
    };
    return { line, shown: line.open ? ordered(shown, held) : [] };
  };
  const rowsOf = (shown: readonly Unit[], inAgent?: string): EntryRow[] =>
    shown.flatMap((unit) =>
      unit.map((entry, index) => ({
        type: "service" as const,
        entry,
        // A hop runs on this computer.
        underAgent: inAgent !== undefined && index === 0,
        ...(inAgent !== undefined ? { inAgent } : {}),
      }))
    );

  // All of an offline agent's services stand under its line, the stopped ones
  // too, so the agent is not shown twice (#6342, services-3); a lone one says
  // "Offline" on its own row.
  const agentOf = (unit: Unit): string | undefined => {
    const agentId = unit[0].model.where.agentId;
    return agentId !== undefined && offline.has(agentId) ? agentId : undefined;
  };
  const counted = new Map<string, number>();
  for (const unit of units) {
    const agentId = agentOf(unit);
    if (agentId !== undefined) counted.set(agentId, (counted.get(agentId) ?? 0) + 1);
  }

  // Each group in its fixed place (#9279): the line of an offline agent stands
  // inside each group it has services in, after the group's own services.
  return SERVICE_GROUPS.flatMap((kind): ServiceRow[] => {
    const own = units.filter((unit) => unit[0].model.kind === kind);
    const found = group(kind, own);
    if (!found) return [];
    const head: ServiceRow = { type: "group", kind, ...found.line };
    if (!found.line.open) return [head];
    const byAgent = new Map<string, Unit[]>();
    for (const unit of own) {
      const agentId = agentOf(unit);
      if (agentId !== undefined && (counted.get(agentId) ?? 0) >= 2) {
        byAgent.set(agentId, [...(byAgent.get(agentId) ?? []), unit]);
      }
    }
    const inAgent = new Set([...byAgent.values()].flat());
    // The agents after the group's own services, by name, so an offline agent
    // never pushes the services that work out of sight (#9279).
    const agents = [...byAgent].map(([agentId, mine]) => ({
      agentId,
      mine,
      name: mine[0][0].model.where.name ?? agentId,
    }));
    const at = (agentId: string) => {
      const index = held?.indexOf(agentRowKey(kind, agentId)) ?? -1;
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    agents.sort((a, b) => (held ? at(a.agentId) - at(b.agentId) : compareNames(a.name, b.name)));
    const agentRows = agents.flatMap(({ agentId, mine, name }): ServiceRow[] => {
      const sub = group(agentGroupId(agentId), mine);
      if (!sub) return [];
      return [{ type: "agent", kind, agentId, name, ...sub.line }, ...rowsOf(sub.shown, agentId)];
    });
    return [head, ...rowsOf(found.shown.filter((unit) => !inAgent.has(unit))), ...agentRows];
  });
}

function agentRowKey(kind: ServiceKind, agentId: string): string {
  return `group ${kind} ${agentGroupId(agentId)}`;
}

/** A key for React, and for the order on screen. */
export function serviceRowKey(row: ServiceRow): string {
  if (row.type === "service") return row.entry.model.id;
  // An agent stands in each group it has services in.
  return row.type === "agent" ? agentRowKey(row.kind, row.agentId) : `group ${row.id}`;
}
