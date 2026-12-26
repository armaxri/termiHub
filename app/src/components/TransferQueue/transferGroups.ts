import { etaFromRate } from "@/utils/byteRate";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import type { TransferGroup } from "@/types/generated/TransferGroup";
import type { TransferQueueState } from "@/types/transfer";
import { countOf } from "@/utils/joinWords";
import { transferPermanentFailureHint } from "./TransferEntry";

/**
 * Folder copies in the Transfers panel (#9133).
 *
 * A folder upload, download or paste copies its tree file by file, one
 * transfer per file, and every one of them carries the folder copy's
 * {@link TransferGroup}. The panel shows such a copy as one folder row: a
 * {@link TransferEntry} built from its files (summed bytes, one state, the
 * name and destination of the folder), drawn by the same `TransferEntryRow`
 * as a file row. The files collapse beneath it. Summaries count the folder
 * once ({@link transferUnits}).
 */

/** The id of a folder row: never a backend transfer id. */
export function groupRowId(groupId: string): string {
  return `group:${groupId}`;
}

/** One folder copy and the file transfers it started (#9133). */
export interface TransferGroupRow {
  /** The folder row, aggregated from {@link members} (see {@link aggregateGroup}). */
  entry: TransferEntry;
  group: TransferGroup;
  /** The file transfers of the copy, in queue order. */
  members: TransferEntry[];
  /** Files that landed. */
  filesDone: number;
  /**
   * The files of the copy: the planned count while the copy runs, when it is
   * known (#9215), else the files it has started so far.
   */
  filesTotal: number;
  /** Files that failed. */
  filesFailed: number;
  /** The file that failed first, or `null` when none failed. */
  firstFailure: TransferEntry | null;
}

/** One row of the panel: a file on its own, or a folder copy. */
export type TransferQueueRow =
  | { kind: "file"; entry: TransferEntry }
  | ({ kind: "group" } & TransferGroupRow);

/**
 * The state of a folder copy (#9133): running while any file runs, else
 * paused while any file is paused, else queued while any waits. Once every
 * file settled: failed when any failed, cancelled when any was cancelled,
 * done otherwise.
 */
export function groupState(members: readonly TransferEntry[]): TransferQueueState {
  const has = (state: TransferQueueState) => members.some((m) => m.state === state);
  if (has("active")) return "active";
  if (has("paused")) return "paused";
  if (has("queued")) return "queued";
  if (has("failed")) return "failed";
  if (has("cancelled")) return "cancelled";
  return "completed";
}

/** A file's size: its total, or for a finished file of unknown size, what it sent. */
function memberTotal(member: TransferEntry): number | null {
  if (member.totalBytes != null) return member.totalBytes;
  return member.state === "completed" ? member.transferred : null;
}

/**
 * Whether the folder row reads the copy's planned totals (#9215): only while
 * the copy has not landed whole. A copy whose every file landed is done even
 * when it copied fewer files than planned (a file that disappeared mid-copy,
 * a name it skipped), so its row never stays stuck below 100%.
 */
function readsPlan(group: TransferGroup, state: TransferQueueState): boolean {
  return group.totalFiles != null && state !== "completed";
}

/**
 * Build the folder row of a copy from its files (#9133): the bytes they sent
 * and their total (unknown while any file's size is), the percent of those,
 * the summed rate of the running files and the time left at it. A copy that
 * planned its walk (#9215) counts against its planned files and bytes from its
 * first file on; never less than what its files already started or sent.
 */
export function aggregateGroup(
  group: TransferGroup,
  members: readonly TransferEntry[]
): TransferGroupRow {
  const state = groupState(members);
  const transferred = members.reduce((sum, m) => sum + m.transferred, 0);
  const totals = members.map(memberTotal);
  const started = totals.every((t) => t != null)
    ? totals.reduce<number>((sum, t) => sum + (t ?? 0), 0)
    : null;
  const planned = readsPlan(group, state);
  const knownStarted = totals.reduce<number>((sum, t) => sum + (t ?? 0), 0);
  const totalBytes =
    planned && group.totalBytes != null
      ? Math.max(group.totalBytes, knownStarted, transferred)
      : started;
  let percent: number | null = null;
  if (state === "completed") percent = 100;
  else if (totalBytes != null && totalBytes > 0) {
    percent = Math.min(100, Math.max(0, Math.round((transferred / totalBytes) * 100)));
  }
  const rate = members
    .filter((m) => m.state === "active")
    .reduce((sum, m) => sum + (m.speedBytesPerSec ?? 0), 0);
  const speedBytesPerSec = state === "active" && rate > 0 ? rate : null;
  const eta =
    speedBytesPerSec != null && totalBytes != null
      ? etaFromRate(totalBytes - transferred, speedBytesPerSec)
      : null;
  const failed = members.filter((m) => m.state === "failed");
  const firstFailure = failed.reduce<TransferEntry | null>(
    (first, m) => (first === null || m.updatedAt < first.updatedAt ? m : first),
    null
  );
  const first = members[0];
  const entry: TransferEntry = {
    id: groupRowId(group.id),
    sessionId: first?.sessionId ?? "",
    direction: first?.direction ?? "upload",
    name: group.name,
    path: group.destination,
    state,
    transferred,
    totalBytes,
    percent,
    speedBytesPerSec,
    etaSeconds: eta != null && eta > 0 ? eta : null,
    group,
    updatedAt: members.reduce((latest, m) => Math.max(latest, m.updatedAt), 0),
  };
  return {
    entry,
    group,
    members: [...members],
    filesDone: members.filter((m) => m.state === "completed").length,
    filesTotal: planned ? Math.max(group.totalFiles ?? 0, members.length) : members.length,
    filesFailed: failed.length,
    firstFailure,
  };
}

/**
 * Split the queue into panel rows (#9133): a file outside any folder copy is
 * its own row; the files of one copy become one folder row, in the place of
 * the copy's first file.
 */
export function groupTransferRows(entries: readonly TransferEntry[]): TransferQueueRow[] {
  const members = new Map<string, { group: TransferGroup; files: TransferEntry[] }>();
  const order: ({ kind: "file"; entry: TransferEntry } | { kind: "group"; id: string })[] = [];
  for (const entry of entries) {
    const group = entry.group;
    if (!group) {
      order.push({ kind: "file", entry });
      continue;
    }
    const known = members.get(group.id);
    if (known) {
      known.files.push(entry);
      // A plan that finished after the copy's first files started rides on
      // the later files only (#9215): the row reads it from whichever has it.
      if (known.group.totalFiles == null && group.totalFiles != null) known.group = group;
    } else {
      members.set(group.id, { group, files: [entry] });
      order.push({ kind: "group", id: group.id });
    }
  }
  return order.map((item) => {
    if (item.kind === "file") return item;
    const { group, files } = members.get(item.id)!;
    return { kind: "group", ...aggregateGroup(group, files) };
  });
}

/**
 * The queue as the user started it (#9133): every file outside a folder copy,
 * and one folder row per copy. Summaries count these, so a copy of 212 files
 * reads as one transfer.
 */
export function transferUnits(entries: readonly TransferEntry[]): TransferEntry[] {
  return groupTransferRows(entries).map((row) => row.entry);
}

/**
 * The folder row's status (#9133): how many of its files landed, "38 of 212
 * files", while the copy runs or once it stopped; `done` once every file
 * landed. A paused copy says so first.
 */
export function groupStatusLabel(row: TransferGroupRow): string {
  if (row.entry.state === "completed") return "done";
  const count = `${row.filesDone} of ${countOf(row.filesTotal, "file")}`;
  return row.entry.state === "paused" ? `paused · ${count}` : count;
}

/**
 * The failure line of a folder row (#9133): how many files failed, then why
 * the first one did, in its own row's words ("1 file failed. Couldn't upload
 * “config.yml” to Build Box: you don't have permission."). `null` while no
 * file failed. `reasonOf` words one file's failure (see
 * `failureReasonText`).
 */
export function groupFailureText(
  row: TransferGroupRow,
  reasonOf: (entry: TransferEntry) => string | null
): string | null {
  if (!row.firstFailure) return null;
  const count = `${countOf(row.filesFailed, "file")} failed.`;
  const reason = reasonOf(row.firstFailure);
  return reason ? `${count} ${reason}` : count;
}

/** The files of a folder copy that Retry may fix: failed ones a retry may help, and cancelled ones. */
export function groupRetryableMembers(row: TransferGroupRow): TransferEntry[] {
  return row.members.filter(
    (m) =>
      m.state === "cancelled" || (m.state === "failed" && transferPermanentFailureHint(m) === null)
  );
}

/** The files of a folder copy still running or waiting: what a group Cancel stops. */
export function groupPendingMembers(row: TransferGroupRow): TransferEntry[] {
  return row.members.filter((m) => !isTerminalTransferState(m.state));
}

/** Whether every file of a folder copy finished, so its rows may leave the list. */
export function isTerminalOnly(row: TransferGroupRow): boolean {
  return row.members.every((m) => isTerminalTransferState(m.state));
}

/**
 * What a failed folder copy left behind (#9135), in its files' own words
 * (`leftoverOf`, see `failureLeftoverText`): the partials of its failed
 * downloads, summed, which Remove and Clear finished discard with the
 * folder's rows; or the note that an in-place upload may be partly written.
 * `null` while the copy is not failed, as Remove only offers itself then.
 */
export function groupLeftoverText(
  row: TransferGroupRow,
  leftoverOf: (entry: TransferEntry) => string | null
): string | null {
  if (row.entry.state !== "failed" || !row.firstFailure) return null;
  const failed = row.members.filter((m) => m.state === "failed");
  return leftoverOf({
    ...row.firstFailure,
    transferred: failed.reduce((sum, m) => sum + m.transferred, 0),
    inPlace: failed.some((m) => m.inPlace === true) || undefined,
  });
}
