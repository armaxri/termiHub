import type { TransferProgress } from "@/services/api";
import type { TransferDirection, TransferGroup } from "@/types/transfer";

/**
 * Transfers whose terminal toast a batch summary owns (#4348).
 *
 * A graphical-session upload (`uploadToRemoteDesktop`) shows one summary toast
 * for a whole drop ("Uploaded 30 files to …"). The global `transfer-progress`
 * handler (`useTransferEvents`) would otherwise also raise a per-file
 * "Uploaded <file>" / "Upload of <file> failed" toast for every one of them.
 * The batch registers its transfers here and the global handler stays quiet
 * for them.
 *
 * Two parts, because a small file can settle before the upload command
 * returns its transfer ids:
 * - a **pending** window per session, opened before the upload is queued and
 *   closed once the ids are known: uploads on that session settling in the
 *   window count as the batch's;
 * - the batch's **ids**, each released once its terminal phase was seen (or
 *   when the batch stops watching).
 */

/** Sessions with a batch upload being queued, refcounted. */
const pendingSessions = new Map<string, number>();
/** Transfer ids whose terminal toast a batch summary owns. */
const batchIds = new Set<string>();

/**
 * Open the pending window for `sessionId`. Call the returned function once
 * the batch's ids are known (or the upload was refused); it is idempotent.
 */
export function openBatchWindow(sessionId: string): () => void {
  pendingSessions.set(sessionId, (pendingSessions.get(sessionId) ?? 0) + 1);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const left = (pendingSessions.get(sessionId) ?? 1) - 1;
    if (left > 0) pendingSessions.set(sessionId, left);
    else pendingSessions.delete(sessionId);
  };
}

/** Mark `ids` as owned by a batch summary. */
export function claimBatchTransfers(ids: string[]): void {
  ids.forEach((id) => batchIds.add(id));
}

/** Forget `ids` (the batch stopped watching them). */
export function releaseBatchTransfers(ids: string[]): void {
  ids.forEach((id) => batchIds.delete(id));
}

/**
 * Whether a settled transfer's terminal toast belongs to a batch summary, so
 * the per-file toast must be skipped. A claimed id is released here: its
 * terminal phase is reported once.
 */
export function isBatchTransfer(progress: {
  transferId: string;
  sessionId: string;
  direction: string;
}): boolean {
  if (batchIds.delete(progress.transferId)) return true;
  return progress.direction === "upload" && pendingSessions.has(progress.sessionId);
}

/*
 * Grouped transfers report once per group (#9403).
 *
 * A folder copy (#9133) and a multi-file batch (#9402) start one transfer per
 * file, all carrying one {@link TransferGroup}. The Transfers panel shows them
 * as one row, so the toasts must not repeat it file by file: the global
 * handler hands every settled file of a registered group to this registry
 * instead of toasting it, and the registry reports the group once, when it
 * settled, to the subscribers of {@link onTransferGroupSettled}.
 *
 * A group settles once every file it started settled and no initiator still
 * holds it ({@link holdTransferGroup}): a folder copy starts its files one
 * after another, so all its started files may have settled long before the
 * copy is done.
 *
 * Like a batch, a small file can settle before its start command returned
 * its id. A grouped start therefore opens a window on its session and
 * direction ({@link openGroupedStart}); a file settling there whose id is
 * not known yet is held back ({@link claimGroupedTerminal}) until the start
 * registers it, or reported on its own once no grouped start is open.
 */

/** How one file of a group ended. */
export type GroupedOutcome = "pending" | "done" | "failed" | "cancelled";

/** One file of a settled group. */
export interface GroupedFile {
  transferId: string;
  outcome: GroupedOutcome;
  /** The file's terminal event, once it settled. */
  progress?: TransferProgress;
}

/** A settled group, as {@link onTransferGroupSettled} reports it. */
export interface TransferGroupReport {
  group: TransferGroup;
  sessionId: string;
  direction: TransferDirection;
  /** Its files, in the order they started. */
  files: GroupedFile[];
}

interface GroupState {
  group: TransferGroup;
  /** Session and direction of its files; known once the first one registered. */
  sessionId: string;
  direction: TransferDirection;
  holds: number;
  files: Map<string, GroupedFile>;
}

/** Open groups, by group id. */
const groups = new Map<string, GroupState>();
/** Transfer id → its open group's id. */
const groupOfTransfer = new Map<string, string>();
/** Grouped starts not yet registered, refcounted by session and direction. */
const pendingGroupedStarts = new Map<string, number>();
/** Terminal events held back while a grouped start was open, by transfer id. */
const heldBack = new Map<string, { key: string; flush: () => void; progress: TransferProgress }>();
const groupListeners = new Set<(report: TransferGroupReport) => void>();

function startKey(sessionId: string, direction: string): string {
  return `${sessionId}\u0000${direction}`;
}

function groupState(group: TransferGroup): GroupState {
  let state = groups.get(group.id);
  if (!state) {
    state = { group, sessionId: "", direction: "upload", holds: 0, files: new Map() };
    groups.set(group.id, state);
  } else if (state.group.totalFiles == null && group.totalFiles != null) {
    // The plan finished after the first files started (#9215).
    state.group = group;
  }
  return state;
}

/** Report `state` once every file settled and nothing holds it. */
function settleIfDone(state: GroupState): void {
  if (state.holds > 0) return;
  const files = [...state.files.values()];
  if (files.some((f) => f.outcome === "pending")) return;
  groups.delete(state.group.id);
  files.forEach((f) => groupOfTransfer.delete(f.transferId));
  if (files.length === 0) return;
  const report: TransferGroupReport = {
    group: state.group,
    sessionId: state.sessionId,
    direction: state.direction,
    files,
  };
  groupListeners.forEach((listener) => listener(report));
}

function outcomeOf(phase: TransferProgress["phase"]): GroupedOutcome {
  if (phase === "done") return "done";
  if (phase === "error") return "failed";
  if (phase === "cancelled") return "cancelled";
  return "pending";
}

function recordSettled(state: GroupState, progress: TransferProgress): void {
  const file = state.files.get(progress.transferId);
  if (!file) return;
  file.outcome = outcomeOf(progress.phase);
  file.progress = progress;
  settleIfDone(state);
}

/**
 * Hold `group` open while its initiator may still start files in it; the
 * group cannot settle before the returned release ran. Idempotent.
 */
export function holdTransferGroup(group: TransferGroup): () => void {
  const state = groupState(group);
  state.holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = groups.get(group.id);
    if (!current) return;
    current.holds = Math.max(0, current.holds - 1);
    settleIfDone(current);
  };
}

/**
 * Open the window of a grouped start on `sessionId` and `direction`. Call
 * the returned function once the start registered its id (or failed); it is
 * idempotent. Held-back files no grouped start claimed are then reported on
 * their own.
 */
export function openGroupedStart(sessionId: string, direction: TransferDirection): () => void {
  const key = startKey(sessionId, direction);
  pendingGroupedStarts.set(key, (pendingGroupedStarts.get(key) ?? 0) + 1);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const left = (pendingGroupedStarts.get(key) ?? 1) - 1;
    if (left > 0) {
      pendingGroupedStarts.set(key, left);
      return;
    }
    pendingGroupedStarts.delete(key);
    for (const [id, held] of [...heldBack]) {
      if (held.key !== key) continue;
      heldBack.delete(id);
      held.flush();
    }
  };
}

/** Register a started file of `group`; a terminal event held back for it now counts. */
export function registerGroupedTransfer(
  transferId: string,
  sessionId: string,
  direction: TransferDirection,
  group: TransferGroup
): void {
  const state = groupState(group);
  state.sessionId = sessionId;
  state.direction = direction;
  if (!state.files.has(transferId)) {
    state.files.set(transferId, { transferId, outcome: "pending" });
  }
  groupOfTransfer.set(transferId, group.id);
  const held = heldBack.get(transferId);
  if (held) {
    heldBack.delete(transferId);
    recordSettled(state, held.progress);
  }
}

/**
 * Start one file of `group` (none: an ungrouped start, run as is). `start`
 * calls `registerInGroup` with the file's transfer id the moment the start
 * command returned it, before seeding its row; until then the grouped-start
 * window is open (see {@link openGroupedStart}).
 */
export async function startGrouped<T>(
  sessionId: string,
  direction: TransferDirection,
  group: TransferGroup | undefined,
  start: (registerInGroup: (transferId: string) => void) => Promise<T>
): Promise<T> {
  if (!group) return start(() => undefined);
  const close = openGroupedStart(sessionId, direction);
  try {
    return await start((transferId) => {
      registerGroupedTransfer(transferId, sessionId, direction, group);
      close();
    });
  } finally {
    close();
  }
}

/**
 * Whether a settled file (`done`, `error` or `cancelled`) belongs to a group,
 * so its own toast must be skipped:
 * - a registered file counts toward its group's one report;
 * - a file the panel already shows under a folder row (`inGroupRow`, a copy
 *   started before a relaunch or in another window) reports in that row;
 * - an unknown file settling while a grouped start is open on its session is
 *   held back; `flush` reports it on its own if no start claims it.
 */
export function claimGroupedTerminal(
  progress: TransferProgress,
  inGroupRow: boolean,
  flush: (() => void) | null
): boolean {
  const groupId = groupOfTransfer.get(progress.transferId);
  if (groupId !== undefined) {
    const state = groups.get(groupId);
    if (state) recordSettled(state, progress);
    return true;
  }
  if (inGroupRow) return true;
  const key = startKey(progress.sessionId, progress.direction);
  if (flush && pendingGroupedStarts.has(key)) {
    heldBack.set(progress.transferId, { key, flush, progress });
    return true;
  }
  return false;
}

/** Subscribe to settled groups. Returns the unsubscribe. */
export function onTransferGroupSettled(
  listener: (report: TransferGroupReport) => void
): () => void {
  groupListeners.add(listener);
  return () => {
    groupListeners.delete(listener);
  };
}

/**
 * Test-only: forget every registration.
 *
 * @internal Test-only hook; no production code calls it.
 */
export function resetBatchTransfersForTest(): void {
  pendingSessions.clear();
  batchIds.clear();
  groups.clear();
  groupOfTransfer.clear();
  pendingGroupedStarts.clear();
  heldBack.clear();
}
