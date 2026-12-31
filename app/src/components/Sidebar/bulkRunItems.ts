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

/** "Start 3", "Stop 2": a run item's action with the count it acts on. */
export function bulkRunAction(id: BulkRunId, count: number): string {
  return tf(ACTION[id], { count });
}

/**
 * A run item's words (#9818): the count it acts on, as "Connect N" names its
 * count, and how many of the selection it leaves alone, "Stop 2 (1 is already
 * stopped)".
 */
export function bulkRunLabel(id: BulkRunId, acting: number, selected: number): string {
  const action = bulkRunAction(id, acting);
  const left = selected - acting;
  if (left === 0 || acting === 0) return action;
  const [one, many] = REST[id];
  const rest = left === 1 ? t(one) : tf(many, { count: left });
  return tf("service.bulk.withRest", { action, rest });
}

/** What {@link bulkRunItem} needs. */
export interface BulkRunSpec<T> {
  id: BulkRunId;
  /** Those of the selection it acts on. */
  acting: readonly T[];
  /** How many the selection holds. */
  selected: number;
  icon: ReactNode;
  /** Act on `acting`. */
  run: (acting: readonly T[]) => void;
  /** Why it is off when it acts on none (#9023). */
  noneReason: string;
}

/**
 * One run item of a bulk menu (#9818, #9935), the one Services and Monitors
 * share: its words name the count it acts on and the rest it leaves alone;
 * it is off, with a reason, when it acts on none.
 */
export function bulkRunItem<T>({
  id,
  acting,
  selected,
  icon,
  run,
  noneReason,
}: BulkRunSpec<T>): BulkRunItem {
  return {
    id,
    label: bulkRunLabel(id, acting.length, selected),
    icon,
    onSelect: () => run(acting),
    disabledReason: acting.length === 0 ? noneReason : null,
  };
}
