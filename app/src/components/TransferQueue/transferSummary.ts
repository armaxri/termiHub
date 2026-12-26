import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { transferUnits } from "./transferGroups";

/**
 * One piece of a transfer summary (#8310): its text and whether it counts
 * failed transfers. A failed part is drawn with the failure glyph in the
 * failure tone by `TransferSummaryParts`, wherever the summary is shown.
 */
export interface TransferSummaryPart {
  /** Stable key of the part (`active`, `failed`, …). */
  key: string;
  /** What the part says: `2 active`, `1 failed`. */
  text: string;
  /** The part counts failed transfers. */
  failed?: boolean;
}

/** How many transfers are in each state, and how many still run or wait. */
export interface TransferCounts {
  /** Running: a paused transfer is not (#8474). */
  active: number;
  /** Paused, by the user or waiting on credentials (#3876). */
  paused: number;
  queued: number;
  completed: number;
  failed: number;
  cancelled: number;
  /** Not finished yet: active, paused or queued. */
  pending: number;
}

/**
 * Count `entries` by state, a folder copy once (#9133): its files count as
 * one transfer in the state of its folder row, so a copy of 212 files reads
 * "1 active", not "212 queued".
 *
 * Failures are the exception (#9293): every failed file counts, inside a
 * folder copy too, whether the copy still runs or has settled. A running copy
 * with a failed file reads "1 active · 1 failed", so a failure never hides
 * behind its folder's state (#8310, #8474). A failed folder row is not
 * counted on top of its failed files.
 */
export function countTransfers(entries: TransferEntry[]): TransferCounts {
  const counts: TransferCounts = {
    active: 0,
    paused: 0,
    queued: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    pending: 0,
  };
  for (const e of transferUnits(entries)) {
    if (!isTerminalTransferState(e.state)) counts.pending++;
    switch (e.state) {
      case "active":
        counts.active++;
        break;
      case "paused":
        counts.paused++;
        break;
      case "queued":
        counts.queued++;
        break;
      case "completed":
        counts.completed++;
        break;
      case "failed":
        // Counted per file below (#9293).
        break;
      case "cancelled":
        counts.cancelled++;
        break;
    }
  }
  counts.failed = entries.filter((e) => e.state === "failed").length;
  return counts;
}

const failedPart = (text: string): TransferSummaryPart => ({ key: "failed", text, failed: true });

/**
 * The Transfers panel header (`2 active · 1 paused · 1 queued · 1 done · 1
 * failed`): every state that has rows. A paused transfer is named apart from
 * the running ones (#8474): it does not move.
 */
export function panelSummaryParts(entries: TransferEntry[]): TransferSummaryPart[] {
  const c = countTransfers(entries);
  const parts: TransferSummaryPart[] = [];
  if (c.active) parts.push({ key: "active", text: `${c.active} active` });
  if (c.paused) parts.push({ key: "paused", text: `${c.paused} paused` });
  if (c.queued) parts.push({ key: "queued", text: `${c.queued} queued` });
  if (c.completed) parts.push({ key: "completed", text: `${c.completed} done` });
  if (c.failed) parts.push(failedPart(`${c.failed} failed`));
  if (c.cancelled) parts.push({ key: "cancelled", text: `${c.cancelled} cancelled` });
  return parts;
}

/**
 * The minimized status-bar item (`1 transferring · 2 failed`): what still runs,
 * else what finished, and always what failed (#8310), so a failure never reads
 * as "finished".
 */
export function indicatorSummaryParts(entries: TransferEntry[]): TransferSummaryPart[] {
  const c = countTransfers(entries);
  const parts: TransferSummaryPart[] = [];
  const settled = c.completed + c.cancelled;
  if (c.pending) parts.push({ key: "pending", text: `${c.pending} transferring` });
  else if (settled) parts.push({ key: "settled", text: `${settled} finished` });
  if (c.failed) parts.push(failedPart(`${c.failed} failed`));
  return parts;
}

const plural = (n: number) => `${n} transfer${n === 1 ? "" : "s"}`;

/**
 * The file browser's line for one session's transfers: what still runs
 * (`2 transfers in progress · 1 failed`), else what failed (`1 transfer
 * failed`), else what finished (`3 transfers done`). A failure shows beside
 * the running count, never only once everything settled (#8310).
 */
export function sessionSummaryParts(entries: TransferEntry[]): TransferSummaryPart[] {
  const c = countTransfers(entries);
  if (c.pending) {
    const parts: TransferSummaryPart[] = [
      { key: "pending", text: `${plural(c.pending)} in progress` },
    ];
    if (c.failed) parts.push(failedPart(`${c.failed} failed`));
    return parts;
  }
  if (c.failed) return [failedPart(`${plural(c.failed)} failed`)];
  if (c.completed) return [{ key: "completed", text: `${plural(c.completed)} done` }];
  return [{ key: "cancelled", text: `${plural(c.cancelled)} cancelled` }];
}

/** A summary as plain text, its parts joined by ` · `. */
export function summaryText(parts: TransferSummaryPart[]): string {
  return parts.map((p) => p.text).join(" · ");
}
