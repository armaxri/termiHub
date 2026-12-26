import { t, tf } from "@/i18n/catalog";
import type { TransferEntry } from "@/types/transfer";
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
