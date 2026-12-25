/**
 * Plain wording for a failed file-browser operation (#6592).
 *
 * The backend types every file-operation failure by its cause — the envelope
 * `code` is `not_found`, `permission_denied`, `already_exists`, `disk_full`,
 * `connection_lost`, … for SFTP, FTP, Docker, WSL, local and agent-hosted
 * sessions alike — and carries the server's own words as the `message`. This
 * module turns that into the toast title the user reads ("Couldn't delete
 * "a.txt": you don't have permission.") and keeps the server's words as the
 * detail line, so nothing the server said is lost.
 */

import { t } from "@/i18n/catalog";
import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";

import { parseBackendError } from "./backendErrorCode";
import { quoteName } from "@/utils/joinWords";
import { getBasename } from "@/utils/paths";

/** Why a file operation failed, as the file browser words and recovers it. */
export type FileOpFailureKind =
  | "not_found"
  | "permission_denied"
  | "already_exists"
  | "is_directory"
  | "too_large"
  | "disk_full"
  | "connection_lost"
  | "agent_reconnecting"
  | "timeout"
  | "not_supported"
  | "other";

/** The envelope codes that name a file-operation cause, by their kind. */
const KIND_BY_CODE: Partial<Record<IpcErrorCode, FileOpFailureKind>> = {
  not_found: "not_found",
  permission_denied: "permission_denied",
  already_exists: "already_exists",
  is_directory: "is_directory",
  too_large: "too_large",
  disk_full: "disk_full",
  connection_lost: "connection_lost",
  // An agent-hosted session whose agent link is down: the request was not
  // sent, or the link dropped under it. The agent is reconnecting (#7346).
  agent_transport_closed: "agent_reconnecting",
  timeout: "timeout",
  agent_timeout: "timeout",
  not_supported: "not_supported",
};

/** The reason clause of the title, after "Couldn't <action> "<name>": ". */
const REASONS: Readonly<Record<Exclude<FileOpFailureKind, "other">, string>> = {
  not_found: "it no longer exists",
  permission_denied: "you don't have permission",
  already_exists: "that name is already taken",
  is_directory: "it is a folder",
  too_large: "the file is too large to open here",
  disk_full: "the disk is full",
  connection_lost: "the connection was lost",
  agent_reconnecting: t("agent.reconnecting.fileOpReason"),
  timeout: "the server did not answer in time",
  not_supported: "this connection can't do that",
};

/** The typed cause of a caught file-operation error (`other` when untyped). */
export function fileOpFailureKind(err: unknown): FileOpFailureKind {
  const { code } = parseBackendError(err);
  return (code && KIND_BY_CODE[code as IpcErrorCode]) || "other";
}

/** A failed file operation, worded for a toast or banner. */
export interface FileOpFailure {
  /** Why it failed. */
  kind: FileOpFailureKind;
  /**
   * One plain sentence: what could not be done and why — the typed cause, or
   * the server's words when there is none.
   */
  title: string;
  /** The server's own words, for the detail line of a typed failure. */
  detail: string;
}

/**
 * Word a failed file operation. `action` is the verb phrase ("delete",
 * "rename", "change permissions for"); `target` the entry's name, or `null`
 * for a phrase that already names it ("open this folder").
 */
export function describeFileOpFailure(
  action: string,
  target: string | null,
  err: unknown
): FileOpFailure {
  const kind = fileOpFailureKind(err);
  // An agent that is reconnecting says what to do, in the same words on
  // every surface, instead of the raw "Remote agent error: …" (#7346).
  const detail =
    kind === "agent_reconnecting"
      ? t("agent.reconnecting.retryHint")
      : parseBackendError(err).message;
  const what = target === null ? action : `${action} ${quoteName(target)}`;
  if (kind !== "other") return { kind, title: `Couldn't ${what}: ${REASONS[kind]}.`, detail };
  // No typed cause: the server's words are the reason.
  return { kind, title: detail ? `Couldn't ${what}: ${detail}` : `Couldn't ${what}.`, detail };
}

/** Whether a failure's detail line adds anything to its title. */
export function hasSeparateDetail(failure: FileOpFailure): boolean {
  return failure.kind !== "other" && failure.detail !== "";
}

/**
 * The single-line message of a failed folder listing (the file browser's
 * error banner): the plain sentence followed by the server's words.
 *
 * `path` is the folder the listing tried to open. A failed listing keeps the
 * previous folder on screen, so the message names the one that failed
 * ("Couldn't open “secret”: …", #8804) rather than "this folder".
 */
export function listingFailureMessage(err: unknown, path?: string): string {
  const target = path ? getBasename(path) : null;
  const failure = describeFileOpFailure(target === null ? "open this folder" : "open", target, err);
  // A listing is too large by its entries, not as a file (#7724).
  if (failure.kind === "too_large") {
    const what = target === null ? "this folder" : quoteName(target);
    const title = `Couldn't open ${what}: it has too many entries to list here.`;
    return failure.detail ? `${title} ${failure.detail}` : title;
  }
  return hasSeparateDetail(failure) ? `${failure.title} ${failure.detail}` : failure.title;
}

/**
 * Whether a worded file-operation failure (a {@link listingFailureMessage}, a
 * toast title) says the connection was lost (#8930): Retry then waits for the
 * session, so a surface that can reconnect offers "Reconnect and retry".
 */
export function isConnectionLostFailure(message: string): boolean {
  return message.includes(`: ${REASONS.connection_lost}.`);
}
