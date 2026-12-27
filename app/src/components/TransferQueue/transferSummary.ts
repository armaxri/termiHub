import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { groupTransferRows } from "./transferGroups";

/**
 * One piece of a transfer summary (#8310): its text and its tone. A failed part
 * is drawn with the failure glyph in the failure tone, a waiting part (#9405)
 * with the warning glyph in the amber tone, by `TransferSummaryParts`,
 * wherever the summary is shown.
 */
export interface TransferSummaryPart {
  /** Stable key of the part (`active`, `failed`, …). */
  key: string;
  /** What the part says: `2 transferring`, `1 failed`. */
  text: string;
  /** The part counts failed transfers. */
  failed?: boolean;
  /**
   * The part counts transfers that wait for something the user has to look at
   * (#9405): the link to reconnect, or credentials. Amber, as their rows' bars
   * are in the panel (#8474).
   */
  warning?: boolean;
}

/** How many transfers are in each state, and how many still run or wait. */
export interface TransferCounts {
  /** Moving data: a paused or waiting transfer is not (#8474, #9405). */
  active: number;
  /**
   * Stopped for a reason the user has to resolve (#9405): a pause that waits
   * on credentials (#3876), or a transfer that waits for its dropped link to
   * reconnect, paused or retrying (#9131).
   */
  waiting: number;
  /** The {@link waiting} transfers whose link dropped (#9131). */
  waitingForLink: number;
  /** Paused by the user. */
  paused: number;
  queued: number;
  completed: number;
  failed: number;
  cancelled: number;
  /** Not finished yet: active, waiting, paused or queued. */
  pending: number;
}

/** The typed cause of a dropped link (#9130). */
const CONNECTION_LOST = "connection_lost";

/** Why a not-finished transfer does not move, if it waits (#9405). */
function waitReason(entry: TransferEntry): "link" | "other" | null {
  // A paused row carrying a reason waits on credentials (#3876) or its link.
  if (entry.state === "paused" && entry.error) {
    return entry.errorCode === CONNECTION_LOST ? "link" : "other";
  }
  // A retried attempt whose link dropped (#9131) moves nothing until it is back.
  if (entry.state === "active" && entry.error && entry.errorCode === CONNECTION_LOST) {
    return "link";
  }
  return null;
}

/**
 * Count `entries` by state, a folder copy once (#9133): its files count as
 * one transfer in the state of its folder row, so a copy of 212 files reads
 * "1 transferring", not "212 queued". A folder copy that runs no file and
 * waits on one counts as waiting (#9405).
 *
 * A transfer that waits for its link or for credentials counts as waiting,
 * never as running or as the user's own pause (#9405).
 *
 * Failures are the exception (#9293): every failed file counts, inside a
 * folder copy too, whether the copy still runs or has settled. A running copy
 * with a failed file reads "1 transferring · 1 failed", so a failure never
 * hides behind its folder's state (#8310, #8474). A failed folder row is not
 * counted on top of its failed files.
 */
export function countTransfers(entries: TransferEntry[]): TransferCounts {
  const counts: TransferCounts = {
    active: 0,
    waiting: 0,
    waitingForLink: 0,
    paused: 0,
    queued: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    pending: 0,
  };
  for (const row of groupTransferRows(entries)) {
    const e = row.entry;
    if (!isTerminalTransferState(e.state)) counts.pending++;
    // A folder copy waits when it runs no file and one of its files waits.
    const reason =
      row.kind === "group"
        ? e.state === "paused"
          ? (row.members.map(waitReason).find((r) => r !== null) ?? null)
          : null
        : waitReason(e);
    if (reason) {
      counts.waiting++;
      if (reason === "link") counts.waitingForLink++;
      continue;
    }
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

/**
 * The one wording table of every transfer summary (#9405): the panel header,
 * the status-bar item and the file browser's line say the same word for the
 * same state.
 */
export const TRANSFER_SUMMARY_WORDS = {
  active: "transferring",
  waitingForLink: "waiting for reconnect",
  waiting: "waiting",
  paused: "paused",
  queued: "queued",
  completed: "done",
  failed: "failed",
  cancelled: "cancelled",
} as const;

/**
 * How long a summary is: `full` names every state that has rows; `short`
 * leaves the finished ones out while something is not finished yet.
 */
export type TransferSummaryForm = "full" | "short";

/**
 * The transfer summary (#9405), from one count ({@link countTransfers}) and
 * one wording table ({@link TRANSFER_SUMMARY_WORDS}): `2 transferring · 1
 * waiting for reconnect · 1 paused · 1 queued · 1 done · 1 failed`.
 *
 * A waiting or paused transfer is never called running (#8474, #9405). A
 * waiting part is amber, a failed part carries the failure glyph (#8310).
 * The `short` form drops the finished counts (done, cancelled) while anything
 * is still to finish; a failure always shows.
 */
export function transferSummaryParts(
  entries: TransferEntry[],
  form: TransferSummaryForm
): TransferSummaryPart[] {
  const c = countTransfers(entries);
  const w = TRANSFER_SUMMARY_WORDS;
  const parts: TransferSummaryPart[] = [];
  const showFinished = form === "full" || c.pending === 0;
  if (c.active) parts.push({ key: "active", text: `${c.active} ${w.active}` });
  if (c.waiting) {
    // Name the link only when every waiting transfer waits for it.
    const word = c.waitingForLink === c.waiting ? w.waitingForLink : w.waiting;
    parts.push({ key: "waiting", text: `${c.waiting} ${word}`, warning: true });
  }
  if (c.paused) parts.push({ key: "paused", text: `${c.paused} ${w.paused}` });
  if (c.queued) parts.push({ key: "queued", text: `${c.queued} ${w.queued}` });
  if (showFinished && c.completed) {
    parts.push({ key: "completed", text: `${c.completed} ${w.completed}` });
  }
  if (c.failed) {
    parts.push({ key: "failed", text: `${c.failed} ${w.failed}`, failed: true });
  }
  if (showFinished && c.cancelled) {
    parts.push({ key: "cancelled", text: `${c.cancelled} ${w.cancelled}` });
  }
  return parts;
}

/** The Transfers panel header: the full summary. */
export function panelSummaryParts(entries: TransferEntry[]): TransferSummaryPart[] {
  return transferSummaryParts(entries, "full");
}

/**
 * The status-bar item and the file browser's line: the short summary, the
 * same counts and words as the panel header (#9405).
 */
export function shortSummaryParts(entries: TransferEntry[]): TransferSummaryPart[] {
  return transferSummaryParts(entries, "short");
}

/** A summary as plain text, its parts joined by ` · `. */
export function summaryText(parts: TransferSummaryPart[]): string {
  return parts.map((p) => p.text).join(" · ");
}
