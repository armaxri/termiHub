import type { ReactNode } from "react";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { BulkRunItem } from "./BulkRowMenuItems";

/** What a bulk menu's run item does to the selection (#9818, #9935). */
export type BulkRunId = "start" | "pause" | "stop" | "restart";

/** The words for those of a selection an item leaves alone, `{ one, many }`. */
const REST: Record<BulkRunId, readonly [MessageId, MessageId]> = {
  start: ["service.bulk.alreadyRunning.one", "service.bulk.alreadyRunning"],
  pause: ["service.bulk.notRunning.one", "service.bulk.notRunning"],
  stop: ["service.bulk.alreadyStopped.one", "service.bulk.alreadyStopped"],
  restart: ["service.bulk.notRunning.one", "service.bulk.notRunning"],
};
const ACTION: Record<BulkRunId, MessageId> = {
  start: "service.bulk.start",
  pause: "service.bulk.pause",
  stop: "service.bulk.stop",
  restart: "service.bulk.restart",
};
/** The bare action, for an item that acts on none (#9969). */
const ACTION_NONE: Record<BulkRunId, MessageId> = {
  start: "service.bulk.start.none",
  pause: "service.bulk.pause.none",
  stop: "service.bulk.stop.none",
  restart: "service.bulk.restart.none",
};

/**
 * Why a row of the selection is left out, when it is not simply in the state
 * the item would put it in (#9969): it can't run here until it is set up
 * again, or until its SSH connection is chosen; it is stopping; it is paused.
 */
export type BulkLeftCause = "setUpAgain" | "chooseConnection" | "stopping" | "paused";

/** The words for a cause, `{ one, many, all }`, in this order in a list. */
const CAUSES: Record<BulkLeftCause, readonly [MessageId, MessageId, MessageId]> = {
  setUpAgain: [
    "service.bulk.setUpAgain.one",
    "service.bulk.setUpAgain",
    "service.bulk.setUpAgain.all",
  ],
  chooseConnection: [
    "service.bulk.chooseConnection.one",
    "service.bulk.chooseConnection",
    "service.bulk.chooseConnection.all",
  ],
  stopping: ["service.bulk.stopping.one", "service.bulk.stopping", "service.bulk.stopping.all"],
  paused: ["service.bulk.paused.one", "service.bulk.paused", "service.bulk.paused.all"],
};
const CAUSE_ORDER = Object.keys(CAUSES) as BulkLeftCause[];

/** How many of the left-out rows each cause holds; the rest are in that state. */
export type BulkLeftCounts = Partial<Record<BulkLeftCause, number>>;

/** "Start 3", "Stop 2": a run item's action with the count it acts on. */
export function bulkRunAction(id: BulkRunId, count: number): string {
  return tf(ACTION[id], { count });
}

const counted = ([one, many]: readonly [MessageId, MessageId, ...MessageId[]], count: number) =>
  count === 1 ? t(one) : tf(many, { count });

/**
 * The left-out rows of `left`, each cause with its count, those simply in the
 * item's state first: "1 is already running", "1 needs setting up again".
 */
function leftParts(
  id: BulkRunId,
  left: number,
  causes: BulkLeftCounts
): { parts: string[]; only: MessageId | null } {
  const given = CAUSE_ORDER.filter((cause) => (causes[cause] ?? 0) > 0);
  const inState = left - given.reduce((sum, cause) => sum + (causes[cause] ?? 0), 0);
  const parts = [
    ...(inState > 0 ? [counted(REST[id], inState)] : []),
    ...given.map((cause) => counted(CAUSES[cause], causes[cause] ?? 0)),
  ];
  const only = inState === 0 && given.length === 1 ? CAUSES[given[0]][2] : null;
  return { parts, only };
}

const joinParts = ([first, ...rest]: string[]): string =>
  rest.length === 0 ? first : tf("service.bulk.causes", { first, rest: joinParts(rest) });

/**
 * A run item's words (#9818): the count it acts on, as "Connect N" names its
 * count, and why the rest of the selection is left alone, "Stop 2 (1 is
 * already stopped)", "Start 1 (1 is already running, 1 needs setting up
 * again)". An item that acts on none names no count: "Start" (#9969).
 */
export function bulkRunLabel(
  id: BulkRunId,
  acting: number,
  selected: number,
  causes: BulkLeftCounts = {}
): string {
  if (acting === 0) return t(ACTION_NONE[id]);
  const action = bulkRunAction(id, acting);
  const left = selected - acting;
  if (left === 0) return action;
  return tf("service.bulk.withRest", {
    action,
    rest: joinParts(leftParts(id, left, causes).parts),
  });
}

/**
 * Why an item that acts on none of `selected` is off (#9969): `inState` (its
 * own words, "All of them already run") when every row is in that state; a
 * cause's "All of them need setting up again" when one cause holds them all;
 * else each cause with its count, "1 is already running, 1 needs setting up
 * again".
 */
export function bulkRunReason(
  id: BulkRunId,
  selected: number,
  causes: BulkLeftCounts,
  inState: string
): string {
  const { parts, only } = leftParts(id, selected, causes);
  if (only) return t(only);
  return parts.length > 1 ? joinParts(parts) : inState;
}

/** What {@link bulkRunItem} needs. */
export interface BulkRunSpec<T> {
  id: BulkRunId;
  /** The selection. */
  items: readonly T[];
  /** Whether it acts on `item`. */
  acts: (item: T) => boolean;
  /**
   * Why it leaves `item` out, when it is not simply in the state the item
   * would put it in (#9969); `null` (or left out) for that.
   */
  whyNot?: (item: T) => BulkLeftCause | null;
  icon: ReactNode;
  /** Act on those it acts on. */
  run: (acting: readonly T[]) => void;
  /** Why it is off when every row is already in that state (#9023). */
  noneReason: string;
}

/**
 * One run item of a bulk menu (#9818, #9935), the one Services and Monitors
 * share: its words name the count it acts on and why it leaves the rest
 * alone; it is off, with the true reason, when it acts on none (#9969).
 */
export function bulkRunItem<T>({
  id,
  items,
  acts,
  whyNot,
  icon,
  run,
  noneReason,
}: BulkRunSpec<T>): BulkRunItem {
  const acting = items.filter(acts);
  const causes: BulkLeftCounts = {};
  for (const item of items) {
    if (acts(item)) continue;
    const cause = whyNot?.(item);
    if (cause) causes[cause] = (causes[cause] ?? 0) + 1;
  }
  return {
    id,
    label: bulkRunLabel(id, acting.length, items.length, causes),
    icon,
    onSelect: () => run(acting),
    disabledReason:
      acting.length === 0 ? bulkRunReason(id, items.length, causes, noneReason) : null,
  };
}
