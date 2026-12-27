/**
 * Stable ids for the hop cards of the jump-host section (#9447).
 *
 * The saved `proxyJump` chain is a plain array of hops without ids, and it
 * stays that way. The section keeps a parallel list of ids beside it, so a
 * card (and the local state of its fields) follows its hop when a hop is
 * removed, restored or moved, instead of sliding onto its neighbour as an
 * index key would.
 */
import { useRef } from "react";
import type { JumpHostConfig } from "@/types/connection";

let nextHopId = 0;

/** A fresh, never reused hop card id. */
export function newHopId(): string {
  nextHopId += 1;
  return `hop-${nextHopId}`;
}

/** A chain and the card id of each of its hops. */
export interface HopsWithIds {
  hops: readonly JumpHostConfig[];
  ids: readonly string[];
}

/**
 * The card ids for `hops`, given the ids last used (`prev`) and the chain the
 * section itself last emitted with its ids (`emitted`):
 *
 * - the chain the section emitted comes back: its ids, so a move, remove or
 *   undo keeps every card on its hop;
 * - an edit from elsewhere that keeps the hop count (a field typed through the
 *   form): the same ids, place by place;
 * - any other new chain (an import, another connection loaded): fresh ids.
 */
export function reconcileHopIds(
  hops: readonly JumpHostConfig[],
  prev: HopsWithIds,
  emitted: HopsWithIds | null
): HopsWithIds {
  if (prev.hops === hops) return prev;
  if (emitted && emitted.hops === hops) return emitted;
  if (prev.ids.length === hops.length) return { hops, ids: prev.ids };
  return { hops, ids: hops.map(() => newHopId()) };
}

/** What {@link useHopIds} gives the section. */
export interface HopIds {
  /** The card id of each hop of the current chain. */
  ids: readonly string[];
  /**
   * Record the chain about to be emitted with the card id of each hop, so the
   * ids follow the hops once the chain comes back as the new value.
   */
  expect: (next: HopsWithIds) => void;
}

/** Keep a stable card id per hop of `hops` (see {@link reconcileHopIds}). */
export function useHopIds(hops: readonly JumpHostConfig[]): HopIds {
  const current = useRef<HopsWithIds | null>(null);
  const emitted = useRef<HopsWithIds | null>(null);
  if (current.current === null) {
    current.current = { hops, ids: hops.map(() => newHopId()) };
  } else if (current.current.hops !== hops) {
    current.current = reconcileHopIds(hops, current.current, emitted.current);
    emitted.current = null;
  }
  return {
    ids: current.current.ids,
    expect: (next) => {
      emitted.current = next;
    },
  };
}
