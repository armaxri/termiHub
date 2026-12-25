import { tf } from "@/i18n/catalog";
import type { ServiceModel } from "@/utils/serviceModel";
import { rowTooltip } from "@/utils/rowTooltip";

/** What one kind of service adds to the shared row tooltip (#8199). */
export interface ServiceKindTooltip {
  /** Its technical type: `HTTP`, `Local (ssh -L)`. */
  type: string;
  /**
   * Where it listens as set up (`http://localhost:8080`, `localhost:15432`);
   * the address others use replaces it while it runs.
   */
  listen: string;
  /** Where a tunnel forwards to (`db:5432`). */
  to?: string;
  /** Who reaches it as its agent reported, in place of what termiHub works out. */
  reach?: string | null;
  /** Its other facts, e.g. the folder a file server serves. */
  facts?: readonly (string | null | undefined | false)[];
}

/** One more thing a row of one kind says (a tunnel's redundant hop). */
export interface ServiceTooltipExtra {
  text: string;
}

/**
 * The service row's tooltip lines under its name (#5770, #8199), one recipe
 * for tunnels and file servers: the state with its reason (what the mark
 * says; a stopped one says none unless it starts by itself), then what it is
 * for, its type with its address and who reaches it, where it runs when that
 * is not this computer, and the kind's own facts. How the type works and the
 * traffic are on its editor and its Activity view.
 */
export function serviceRowTooltip(
  model: ServiceModel,
  kind: ServiceKindTooltip,
  extra?: ServiceTooltipExtra
): string[] {
  const { address } = model;
  const reach =
    kind.reach ||
    (address?.copy
      ? address.on
        ? tf("service.reach.onlyOn", { machine: address.on })
        : address.reach
      : null);
  const at = address?.copy ?? kind.listen;
  const addressLine = [kind.type, kind.to ? `${at} → ${kind.to}` : at, reach]
    .filter(Boolean)
    .join(" · ");
  // What its mark says (stateMark): nothing under an offline agent's line,
  // which says it once (#6888), nor while it is stopped, unless it starts by
  // itself ("Stopped · starts with termiHub", #6776).
  // A folder shared for now is marked in every state (#8791).
  const marked =
    model.state === "stopped"
      ? model.startsBy !== undefined || model.temporary !== undefined
      : !(model.state === "notReachable" && model.underOfflineAgent);
  return rowTooltip({
    state: [
      marked ? model.stateLabel : null,
      marked ? model.startsBy : null,
      marked ? model.reason : null,
      model.state === "running" ? model.risk : null,
      // Said once (#8791): it is removed when termiHub closes.
      model.temporary,
      extra?.text,
    ]
      .filter(Boolean)
      .join(" · "),
    facts: [
      model.description?.trim() || model.what,
      addressLine,
      model.machine !== undefined
        ? tf("service.tooltip.runsOn", { machine: model.where.label })
        : null,
      ...(kind.facts ?? []),
    ],
  });
}
