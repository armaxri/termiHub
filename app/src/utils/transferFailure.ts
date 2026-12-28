/**
 * Plain wording for a failed transfer (#9130), shared by the Transfers row
 * and the failure toast.
 *
 * The engine types a failed transfer by the same envelope codes the file
 * browser types its operations by (`permission_denied`, `disk_full`,
 * `not_found`, `connection_lost`, …) and says which end refused. This module
 * words it through {@link describeFileOpFailure}, so a failed upload and a
 * failed delete of the same file read alike: "Couldn't save “a.txt” on this
 * computer: you don't have permission." The engine's own text (`SSH error: …`,
 * `os error 13`, a long path) stays as the detail line.
 */

import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import type { TransferDirection } from "@/types/generated/TransferDirection";
import type { TransferSide } from "@/types/generated/TransferSide";

import { describeFileOpFailure, fileOpFailureKind, type FileOpFailure } from "./fileOpError";
import type { FileOpFailureKind } from "./fileOpError";
import { quoteName } from "./joinWords";
import { permanentFailureHint } from "./permanentFailureHint";

/** What a failed transfer says about itself. */
export interface TransferFailureSource {
  /** Upload or download. */
  direction: TransferDirection;
  /** The file's name. */
  name: string;
  /** The engine's own words. */
  error: string;
  /** The typed cause, when the engine knows it. */
  errorCode?: IpcErrorCode;
  /** The end that failed, when the engine knows it. */
  errorSide?: TransferSide;
}

/** How the sentence names the far end and the kind of transfer. */
export interface TransferFailureContext {
  /** The machine on the far end, as the Transfers row names it. */
  host?: string | null;
  /** A local-disk copy: both ends are this computer. */
  localCopy?: boolean;
}

/** The envelope-shaped error {@link describeFileOpFailure} reads. */
function asBackendError(source: TransferFailureSource): unknown {
  return source.errorCode ? { code: source.errorCode, message: source.error } : source.error;
}

/**
 * The verb phrase the sentence opens with, naming the end that failed:
 * a download writes on this computer and reads on the far end, an upload the
 * other way round.
 */
function transferAction(source: TransferFailureSource, context: TransferFailureContext): string {
  const name = quoteName(source.name);
  if (context.localCopy) return `copy ${name}`;
  const writes = (source.direction === "download") === (source.errorSide === "local");
  const verb = writes ? "save" : "read";
  switch (source.errorSide) {
    case "local":
      return `${verb} ${name} on this computer`;
    case "remote":
      return `${verb} ${name} on ${context.host || "the server"}`;
    default:
      return `${source.direction} ${name}`;
  }
}

/** Why a transfer failed, by its typed cause (`other` when untyped). */
export function transferFailureKind(
  source: Pick<TransferFailureSource, "errorCode">
): FileOpFailureKind {
  return source.errorCode ? fileOpFailureKind({ code: source.errorCode, message: "" }) : "other";
}

/**
 * What Retry can do for a failed transfer (#9743):
 * - `retry`: the cause may go away (a dropped connection, a timeout), or the
 *   failure carries no reason, so Retry is offered.
 * - `fix-first`: the cause will not go away by itself (no permission, no free
 *   space, a missing path); `hint` says what must change first ("Retry won't
 *   help until …") and no plain Retry is offered.
 *
 * A labelled "Retry anyway" for a `fix-first` cause (#9000) would be a field on
 * that arm, so every surface reading this offers it alike.
 */
export type TransferRetryAdvice = { kind: "retry" } | { kind: "fix-first"; hint: string };

/**
 * The one Retry rule of a failed transfer (#9743), shared by the Transfers
 * row (its hint line and disabled Retry, #8961), the panel's "Retry failed"
 * count (#8393) and the failure toasts, so they never give opposite advice.
 * A typed cause decides (#9130); the engine's words are read only for a
 * failure that carries none.
 */
export function transferRetryAdvice(
  source: Pick<TransferFailureSource, "errorCode"> & { error?: string | null }
): TransferRetryAdvice {
  if (!source.error?.trim()) return { kind: "retry" };
  const hint = permanentFailureHint(source.error, { kind: transferFailureKind(source) });
  return hint === null ? { kind: "retry" } : { kind: "fix-first", hint };
}

/**
 * Word a failed transfer: the plain cause and the end that failed as the
 * title, the engine's own words as the detail.
 */
export function describeTransferFailure(
  source: TransferFailureSource,
  context: TransferFailureContext = {}
): FileOpFailure {
  return describeFileOpFailure(transferAction(source, context), null, asBackendError(source));
}
