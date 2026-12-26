import { useEffect, useState } from "react";
import { clock } from "@/utils/clock";
import type { TransferEntry } from "@/types/transfer";
import { formatElapsed } from "@/utils/formatters";

/**
 * Seconds without a byte after which an active row says so (#9176). The
 * engine keeps waiting until its own `STALL_TIMEOUT` (60 s,
 * `crates/core/src/files/transfer/attempt.rs`) abandons the attempt and
 * retries it; until then the row tells the user nothing is arriving instead of
 * showing a silently frozen bar.
 */
export const STALL_NOTICE_SECONDS = 10;

/** How often a watched row re-reads the time. */
const STALL_TICK_MS = 1000;

/** The fields of a row its stall depends on. */
type StallInput = Pick<TransferEntry, "state" | "error" | "updatedAt">;

/**
 * Whether a row's data can stall: it is active and not between two attempts
 * (a retried attempt already says "retrying", #9131).
 */
function canStall(entry: StallInput): boolean {
  return entry.state === "active" && !entry.error;
}

/**
 * Whole seconds the row has moved no data, or `null` while it is under
 * {@link STALL_NOTICE_SECONDS} or cannot stall (see {@link canStall}).
 *
 * The engine emits a progress event only when bytes move (or the state
 * changes), so the row's `updatedAt` is the time of its last data. `seenAt`
 * is when this window first showed the row: a row restored or shown with an
 * old `updatedAt` counts from then, so it never opens on a stale "No data for
 * 3h" before the engine had a chance to say anything.
 */
export function transferStallSeconds(
  entry: StallInput,
  now: number,
  seenAt = Number.NEGATIVE_INFINITY
): number | null {
  if (!canStall(entry)) return null;
  const since = Math.max(entry.updatedAt, seenAt);
  const seconds = Math.floor((now - since) / 1000);
  return seconds >= STALL_NOTICE_SECONDS ? seconds : null;
}

/** The row's stall notice: "No data for 12s…" (#9176). */
export function stallLabel(seconds: number): string {
  return `No data for ${formatElapsed(seconds)}…`;
}

/**
 * The live {@link transferStallSeconds} of a row (#9176). A row that can stall
 * re-reads the time once a second; the value stays `null`, and the memoised
 * row does not re-render, until the row has been quiet for
 * {@link STALL_NOTICE_SECONDS}. A progress sample (a new `updatedAt`) clears
 * it at once.
 */
export function useTransferStallSeconds(entry: TransferEntry): number | null {
  const [seenAt] = useState(() => clock.now());
  const watching = canStall(entry);
  const { updatedAt, state, error } = entry;
  const [seconds, setSeconds] = useState<number | null>(() =>
    transferStallSeconds(entry, clock.now(), seenAt)
  );
  useEffect(() => {
    const row: StallInput = { state, error, updatedAt };
    const read = () => setSeconds(transferStallSeconds(row, clock.now(), seenAt));
    read();
    if (!watching) return;
    const id = clock.setInterval(read, STALL_TICK_MS);
    return () => clock.clearInterval(id);
  }, [watching, updatedAt, state, error, seenAt]);
  return seconds;
}
