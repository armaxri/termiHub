import { create } from "zustand";

import type { SavedRow } from "@/hooks/useJustSavedRow";
import type { ServiceKind } from "@/utils/serviceModel";

/**
 * The lists whose editors mark the row they just saved (#8029), beside
 * Automations and Schedules (#5687, #6024), which keep theirs in
 * `useAutomationSections`. Each list shows the one shared mark (#7954).
 */
export type SavedRowList =
  | "connections"
  | "agentConnections"
  | "workspaces"
  | "services"
  | "monitors";

interface SavedRowsState {
  /** Per list, the item its editor saved last; `seq` tells two saves apart. */
  saved: Record<SavedRowList, SavedRow | null>;
}

/** Session-only: what each list's editor saved last. */
export const useSavedRows = create<SavedRowsState>(() => ({
  saved: {
    connections: null,
    agentConnections: null,
    workspaces: null,
    services: null,
    monitors: null,
  },
}));

/**
 * Mark `id` as the item `list`'s editor just saved: its row shows the shared
 * just-saved wash (#7954, #8029). Call it once the save has succeeded, with
 * the id the list's row is keyed by.
 */
export function markRowSaved(list: SavedRowList, id: string): void {
  useSavedRows.setState((s) => ({
    saved: { ...s.saved, [list]: { id, seq: (s.saved[list]?.seq ?? 0) + 1 } },
  }));
}

/** The saved-row key of an agent's connection: definition ids are per agent. */
export function agentDefinitionRowKey(agentId: string, definitionId: string): string {
  return `${agentId}/${definitionId}`;
}

/**
 * The key a service row is known by (its inline rename, its just-saved mark):
 * a tunnel and a file server may share an id.
 */
export function serviceItemKey(kind: ServiceKind, id: string): string {
  return `${kind}:${id}`;
}
