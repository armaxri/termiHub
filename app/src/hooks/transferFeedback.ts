import { TransferTerminalError } from "@/services/api";
import { toast } from "@/components/ui";
import { frontendLog } from "@/utils/frontendLog";
import { dispatchTransferIntentBestEffort } from "@/store/transfersBridge";
import type { TransferDirection, TransferGroup } from "@/types/transfer";
import { errorMessage } from "@/utils/errorMessage";
import { getBasename } from "@/utils/paths";
import { quoteName } from "@/utils/joinWords";
import { fileOpFailureKind } from "@/utils/fileOpError";
import { permanentFailureCause } from "@/utils/permanentFailureHint";
import { displayAddressesIn } from "@/utils/rawPath";

/**
 * Shared transfer-feedback helpers used by both the SFTP (`useFileSystem`) and
 * session (`useSessionFileSystem`) file-browser hooks. Extracted during the SFTP
 * convergence (#2421) so the two hooks drive an identical transfer contract —
 * the pending toast, the single-terminal-toast rule, and the Transfer-Queue seed
 * — over their respective dedicated-channel commands (`sftp_*` vs `session_*`).
 */

/** Numbers the progress toasts of {@link transferProgress}. */
let nextTransferToastId = 0;

/**
 * Show a transfer leg that reports no Transfers row (#9518) in the shared
 * progress toast: Hide takes it off the terminal while the leg runs, and its
 * outcome still toasts under the returned id. Such a leg (a byte-based
 * round-trip) has no cancel, so it offers no Stop.
 */
export function transferProgress(title: string): string | number {
  return toast.progress({ id: `transfer-leg-${++nextTransferToastId}`, title });
}

/** Extract a human-readable message from an unknown transfer error. */
export function transferErrorMessage(error: unknown): string {
  return errorMessage(error);
}

/** Where a path ends in a message: a separator, a space, punctuation or the end. */
const PATH_END = /(?=$|[/\\\s:;,'"\u201d)]|\.(?:$|\s))/;

/** Regex-safe `text`. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a failed item's `error` will fail every item after it too (#10182):
 * its cause is one Retry won't fix (the shared rule of
 * {@link permanentFailureCause}) and it concerns the destination, not the one
 * item. A full disk always does; no permission or a missing path does when
 * the error names the `destination` folder (or a path inside it), as a
 * read-only folder's refusal does. An unreadable source file does not: the
 * other items may still copy.
 */
export function restWillFailToo(error: unknown, destination: string): boolean {
  const message = displayAddressesIn(transferErrorMessage(error));
  const cause = permanentFailureCause(message, { kind: fileOpFailureKind(error) });
  if (cause === null) return false;
  if (cause === "disk_full") return true;
  const folder = destination.replace(/[/\\]+$/, "");
  // The root folder would read into every path.
  if (folder === "") return false;
  // The folder itself or a path inside it, not a sibling named like it.
  return new RegExp(escapeRegExp(folder) + PATH_END.source).test(message);
}

/**
 * The action a transfer `label` names, for a "Couldn't …" failure title
 * (#7098): `Download "a.txt"` → `download “a.txt”`, `Upload` → `upload`.
 */
export function failedAction(label: string): string {
  const action = label.charAt(0).toLowerCase() + label.slice(1);
  return action.replace(/"([^"]*)"/g, "\u201c$1\u201d");
}

/**
 * Seed a `queued` Transfer Queue row from the id a transfer start command
 * returns — the panel then opens without waiting for a `transfer-progress`
 * event, which can be dropped/delayed under memory pressure (#1632). The row is
 * keyed by the backend `transferId`, so a later event upserts (never duplicates)
 * it. Since #2229 the `transfers` region is authoritative, so the seed is a
 * reliable client `transfer.seed` intent against the shared store (idempotent
 * server-side — it never overwrites an already-advanced row); a bridge hiccup is
 * swallowed and logged.
 */
export function seedTransferQueueRow(seed: {
  transferId: string;
  sessionId: string;
  direction: TransferDirection;
  remotePath: string;
  /**
   * Where a download lands on this computer (#5834). The finished row then
   * offers to show the file in the OS file manager.
   */
  localPath?: string;
  /**
   * The folder copy the file is one of (#9133): the panel shows it under the
   * copy's folder row.
   */
  group?: TransferGroup;
}): void {
  dispatchTransferIntentBestEffort("transfer.seed", {
    seed: {
      id: seed.transferId,
      sessionId: seed.sessionId,
      direction: seed.direction,
      name: getBasename(seed.remotePath),
      path: seed.remotePath,
      ...(seed.localPath ? { localPath: seed.localPath } : {}),
      ...(seed.group ? { group: seed.group } : {}),
    },
  });
}

/**
 * Run a queued file transfer with user feedback (transfers must never fail
 * silently).
 *
 * No pending toast (#9403): the transfer's start seeds its Transfers panel row
 * (#1632) and the panel opens on it, so the row is the progress, with its
 * Cancel. A toast beside it would only repeat it, for every file of a batch.
 *
 * The **terminal** success/error toast is owned exclusively by the
 * `transfer-progress` event path (`useTransferEvents`, #1286) so a single
 * transfer produces exactly one terminal toast (a grouped file none: its group
 * reports once). This helper therefore does not emit its own success/error
 * toast for a transfer that reached the backend; a {@link TransferTerminalError}
 * (`done`/`cancelled`/`error` from the transfer channel) was surfaced there.
 *
 * An **early** failure that never produced a transfer event (invalid session,
 * permission error thrown before the transfer starts, a copy temp-file paste leg
 * that fails synchronously) is still surfaced here via `toast.failure`, since no
 * `transfer-progress` event will cover it. Its toast reads "Couldn't <label>"
 * with the error as the reason, and offers Retry when the caller passes
 * `messages.retry` (#7098): nothing was sent, so trying again is safe. The
 * rejection is always swallowed so callers never produce an unhandled
 * rejection. Returns whether the transfer succeeded.
 */
export async function runTransfer(
  label: string,
  action: () => Promise<unknown>,
  messages: { retry?: () => void } = {}
): Promise<boolean> {
  try {
    await action();
    // Success toast is raised by the transfer-progress event path (#1286).
    return true;
  } catch (error) {
    // The event path already surfaced this (success/error toast) or is
    // intentionally quiet (cancel).
    if (error instanceof TransferTerminalError) return false;
    frontendLog("sftp_transfer", `${label} failed: ${transferErrorMessage(error)}`);
    toast.failure({
      title: `Couldn't ${failedAction(label)}`,
      reason: error,
      retry: messages.retry,
    });
    return false;
  }
}

/**
 * Open a native file picker (Save-as / Open) for a file-browser action, turning
 * a failure to open it into an error toast instead of a silent unhandled
 * rejection (#3458). Resolves to the picked path, or `null` when the user
 * cancelled or the picker failed.
 */
export async function pickPathOrReport(
  label: string,
  pick: () => Promise<string | string[] | null>
): Promise<string | null> {
  try {
    const picked = await pick();
    if (Array.isArray(picked)) return picked[0] ?? null;
    return picked;
  } catch (error) {
    frontendLog("file_transfer", `${label}: file picker failed: ${transferErrorMessage(error)}`);
    toast.failure({ title: `Couldn't ${failedAction(label)}`, reason: error });
    return null;
  }
}

/**
 * Like {@link pickPathOrReport}, for a picker that allows several paths
 * (#6165): every picked path, in the picker's order; none when it was
 * cancelled or failed (the failure is reported).
 */
export async function pickPathsOrReport(
  label: string,
  pick: () => Promise<string | string[] | null>
): Promise<string[]> {
  try {
    const picked = await pick();
    if (picked === null) return [];
    return Array.isArray(picked) ? picked : [picked];
  } catch (error) {
    frontendLog("file_transfer", `${label}: file picker failed: ${transferErrorMessage(error)}`);
    toast.failure({ title: `Couldn't ${failedAction(label)}`, reason: error });
    return [];
  }
}

/**
 * Run a **blocking** transfer that produces NO `transfer-progress` events — a
 * local Save-as copy or a byte-based (Docker / FTP / remote-agent)
 * download/upload round-trip — with self-contained feedback
 * ("every action gives feedback").
 *
 * Unlike {@link runTransfer}, which defers the terminal *success* toast to the
 * event path (`useTransferEvents`), this helper owns the whole
 * `progress → success/error` lifecycle itself, because no `transfer-progress`
 * event will ever cover a blocking round-trip — so deferring would leave the
 * action silent on success. The single toast updates in place as the action
 * settles; a failure reads "Couldn't <errorLabel>", with Retry when the caller
 * passes `messages.retry` (#7098). The rejection is always swallowed so callers
 * never produce an unhandled rejection. Returns whether the transfer succeeded.
 */
export async function runBlockingTransfer(
  action: () => Promise<unknown>,
  messages: { loading: string; success: string; errorLabel: string; retry?: () => void }
): Promise<boolean> {
  const toastId = transferProgress(messages.loading);
  try {
    await action();
    // toast-policy: background — a blocking transfer finished; no transfer event reports it
    toast.success(messages.success, { id: toastId });
    return true;
  } catch (error) {
    frontendLog("file_transfer", `${messages.errorLabel} failed: ${transferErrorMessage(error)}`);
    toast.failure({
      title: `Couldn't ${failedAction(messages.errorLabel)}`,
      reason: error,
      retry: messages.retry,
      id: toastId,
    });
    return false;
  }
}

/**
 * Run a transfer whose transport shape is only known once it runs — the paste
 * case, where a single leg may drive the dedicated SFTP channel *or* fall back
 * to a byte-based (Docker / FTP / remote-agent) round-trip depending on both
 * endpoints' capabilities. The `action` resolves to whether it drove the
 * **tracked** (event-emitting) channel:
 *   - `true`  → the `transfer-progress` event path owns the terminal success
 *     toast (`useTransferEvents`, #1286), so this helper only dismisses the
 *     pending toast — never a double toast on the SFTP path;
 *   - `false` → the byte-based leg emits no event and would otherwise complete
 *     silently (#2906), so this helper raises the success toast itself.
 *
 * Errors mirror {@link runTransfer}: a {@link TransferTerminalError} was already
 * surfaced (or intentionally suppressed on cancel) by the event path, so it only
 * dismisses the pending toast; any other error is surfaced here as "Couldn't
 * <label>", with Retry when the caller passes `messages.retry` (#7098). A caller
 * that copies several entries in turn passes none: retrying one entry would not
 * finish the rest. The rejection is always swallowed so callers never produce an unhandled
 * rejection. Returns whether the transfer succeeded.
 */
export async function runMaybeTrackedTransfer(
  label: string,
  action: () => Promise<boolean>,
  messages: {
    loading: string;
    success: string;
    retry?: () => void;
    queued?: boolean;
    /**
     * Raise the byte-based success toast itself, e.g. as an Undo offer
     * (#9600): gets the message and the loading toast to turn into it, and
     * returns whether it did. Otherwise the plain success toast is shown.
     */
    raiseSuccess?: SuccessRaiser;
  }
): Promise<boolean> {
  // A leg on a queue-capable session shows its progress in its Transfers row
  // (#9403), so it raises no pending toast.
  const toastId = messages.queued ? undefined : transferProgress(messages.loading);
  const outcome = await settleMaybeTracked(
    action,
    toastId,
    messages.success,
    messages.raiseSuccess
  );
  if (outcome.ok) return true;
  if (outcome.surfaced) {
    // The event path already surfaced this (or is quiet on cancel).
    if (toastId !== undefined) toast.dismiss(toastId);
    return false;
  }
  frontendLog("file_transfer", `${label} failed: ${transferErrorMessage(outcome.error)}`);
  toast.failure({
    title: `Couldn't ${failedAction(label)}`,
    reason: outcome.error,
    retry: messages.retry,
    id: toastId,
  });
  return false;
}

/**
 * Raises a byte-based leg's success toast in place of the plain one (#9600);
 * returns whether it did.
 */
export type SuccessRaiser = (message: string, toastId: string | number | undefined) => boolean;

/** How a maybe-tracked leg ended, see {@link settleMaybeTracked}. */
export type LegOutcome =
  | { ok: true }
  /**
   * `surfaced`: the transfer event path already reported it (or is quiet on
   * cancel). `cancelled`: the user cancelled the transfer (#9402), which is
   * no failure.
   */
  | { ok: false; error: unknown; surfaced: boolean; cancelled: boolean };

/**
 * Run a maybe-tracked leg under the loading toast `toastId` (none for a leg
 * whose Transfers row shows its progress, #9403) and settle its success
 * feedback ({@link runMaybeTrackedTransfer}): a tracked leg leaves the success
 * toast to the event path, a byte-based one turns the loading toast into
 * `success`. A failure is handed back for the caller to report.
 */
export async function settleMaybeTracked(
  action: () => Promise<boolean>,
  toastId: string | number | undefined,
  success: string,
  raiseSuccess?: SuccessRaiser
): Promise<LegOutcome> {
  try {
    const tracked = await action();
    if (tracked) {
      // Dedicated channel: the transfer-progress event path raises the success
      // toast, so avoid a second one here.
      if (toastId !== undefined) toast.dismiss(toastId);
    } else if (!raiseSuccess?.(success, toastId)) {
      // Byte-based round-trip: no event will cover it, so own the success toast.
      // toast-policy: background — a byte-based transfer finished; no transfer event reports it
      toast.success(success, toastId === undefined ? undefined : { id: toastId });
    }
    return { ok: true };
  } catch (error) {
    const terminal = error instanceof TransferTerminalError;
    return {
      ok: false,
      error,
      surfaced: terminal,
      cancelled: terminal && error.phase === "cancelled",
    };
  }
}

/** Toast wording for one Upload / Download button leg. */
const LEG_LABELS = {
  Download: { pending: "Downloading", done: "Downloaded" },
  Upload: { pending: "Uploading", done: "Uploaded" },
} as const;

/**
 * Run one Upload / Download leg of the shared pane transfer engine (#3913)
 * with the feedback its transport needs. A queued leg raises no pending toast
 * (its Transfers row shows the progress, #9403) and defers its success toast
 * to the transfer-progress event path (`runTransfer`); a byte-based leg emits
 * no event, so it owns its loading → success / error toast (#2906).
 * Its failure toast offers Retry, which runs the leg again with the same
 * feedback (#7098). Resolves to whether the leg succeeded.
 */
export function runButtonLeg(
  queued: boolean,
  verb: keyof typeof LEG_LABELS,
  fileName: string,
  leg: () => Promise<unknown>,
  onDone?: (ok: boolean) => void
): Promise<boolean> {
  const labels = LEG_LABELS[verb];
  const loading = `${labels.pending} ${fileName}…`;
  const retry = () => void runButtonLeg(queued, verb, fileName, leg, onDone).then(onDone);
  if (queued) return runTransfer(`${verb} ${quoteName(fileName)}`, leg, { retry });
  return runBlockingTransfer(leg, {
    loading,
    success: `${labels.done} ${fileName}`,
    errorLabel: `${verb} ${quoteName(fileName)}`,
    retry,
  });
}
