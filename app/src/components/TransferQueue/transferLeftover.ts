import { t, tf } from "@/i18n/catalog";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { formatBytes } from "@/utils/formatters";

/**
 * What a failed transfer left behind (#9135), as one sentence for its row, or
 * `null` when it left nothing worth saying.
 *
 * - A failed **download** keeps the bytes it wrote in a hidden partial beside
 *   its destination, so Retry resumes there: "312.0 MB kept to resume. Remove
 *   discards it." After a full disk on this computer it leads with the way
 *   out: "Free space, then Retry, or Remove to discard the 312.0 MB kept."
 * - A failed **in-place upload** (a server that can't replace the file in one
 *   step, #7299) may have left the remote file partly written, worded as the
 *   Cancel control warns of it.
 */
export function failureLeftoverText(entry: TransferEntry): string | null {
  if (entry.state !== "failed") return null;
  if (entry.direction === "upload") {
    return entry.inPlace === true ? t("transfer.failed.inPlace.note") : null;
  }
  if (entry.transferred <= 0) return null;
  const size = formatBytes(entry.transferred);
  const localDiskFull = entry.errorCode === "disk_full" && entry.errorSide === "local";
  return tf(localDiskFull ? "transfer.failed.kept.diskFull.note" : "transfer.failed.kept.note", {
    size,
  });
}

/**
 * A kept partial at least this large asks before Remove or Clear finished
 * discards it (#9200): a misclick must not throw away a long download that
 * Retry could finish.
 */
export const LARGE_PARTIAL_BYTES = 100 * 1024 * 1024;

/**
 * The bytes a failed download keeps to resume when they are worth asking
 * about (at least {@link LARGE_PARTIAL_BYTES}), or `null`.
 */
export function largeKeptPartial(entry: TransferEntry): number | null {
  if (entry.state !== "failed" || entry.direction !== "download") return null;
  return entry.transferred >= LARGE_PARTIAL_BYTES ? entry.transferred : null;
}

/** What a Cancel would throw away: Cancel all's (#9599), a row's or a folder row's (#9742). */
export interface CancelLoss {
  /** How many unfinished transfers it cancels. */
  count: number;
  /** The bytes the running and paused ones already copied, which a cancel discards. */
  copied: number;
  /**
   * The started in-place uploads (#7299), by name: the server can't replace
   * their file in one step, so a cancel may leave it partly written.
   */
  inPlace: string[];
  /**
   * Whether that is worth asking about first: at least
   * {@link LARGE_PARTIAL_BYTES} copied, or any started in-place upload. A
   * transfer or queue that has copied little goes at once.
   */
  asks: boolean;
}

/**
 * What cancelling every unfinished transfer of `entries` would discard: the
 * rule of {@link largeKeptPartial} applied to Cancel all (#9599) and to a
 * row's or folder row's own Cancel (#9742). A cancel deletes the partial file,
 * so Retry starts over from zero.
 */
export function cancelLoss(entries: readonly TransferEntry[]): CancelLoss {
  const pending = entries.filter((e) => !isTerminalTransferState(e.state));
  const started = pending.filter((e) => e.state !== "queued");
  const copied = started.reduce((sum, e) => sum + Math.max(0, e.transferred), 0);
  const inPlace = started
    .filter((e) => e.direction === "upload" && e.inPlace === true)
    .map((e) => e.name);
  return {
    count: pending.length,
    copied,
    inPlace,
    asks: pending.length > 0 && (copied >= LARGE_PARTIAL_BYTES || inPlace.length > 0),
  };
}
