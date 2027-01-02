/**
 * Pure helpers that keep a remote file's editor honest about its connection and
 * its failures (#7097): the connection state the toolbar shows, the plain
 * "Couldn't …" wording of the save / load errors, and the pre-save check for a
 * remote change.
 */
import type { Attention } from "@/utils/attention";
import type { ProjectedSessionLifecycleSlice } from "@/store/useSessionLifecycle";
import { failureReason } from "@/components/ui/Toast/failureReason";
import { parseBackendError } from "@/utils/backendErrorCode";
import { connectionStateHeading } from "@/utils/connectionStateCopy";
import { permanentFailureHint } from "@/utils/permanentFailureHint";

/**
 * The link behind a remote editor tab, in the connection-state words of
 * `docs/copy-style.md`: up, coming back (`reconnecting`), a reconnect that gave
 * up or a connect that did not get in (`failed`), or a session that is over
 * (`ended`).
 */
export type RemoteLink = "up" | "reconnecting" | "failed" | "ended";

/**
 * The link state from the owning session's projected lifecycle. Anything not
 * known to be down, an unknown session included, is `up`, so a tab with no
 * lifecycle record never shows a false alarm.
 */
export function remoteLinkFromLifecycle(
  slice: Pick<
    ProjectedSessionLifecycleSlice,
    "reconnecting" | "disconnectError" | "sessionLost" | "exited" | "filesOnly"
  >
): RemoteLink {
  if (slice.reconnecting) return "reconnecting";
  if (slice.disconnectError !== undefined) return "failed";
  if (slice.sessionLost || (slice.exited && !slice.filesOnly)) return "ended";
  return "up";
}

/**
 * The toolbar mark for a link that needs attention, in the attention vocabulary
 * (`app/src/utils/attention.ts`): amber while it reconnects, red once it is gone.
 * `null` while the link is up.
 */
/**
 * Why an editor action that needs the server is off, or `null` while it can
 * reach it (#10119, #10302). One rule for every such action: the toolbar's
 * Save and "Save with sudo…", and the file banners' Save to recreate it,
 * Compare and Reload, so all of them give the same reason.
 */
export function linkDownReason(remote: boolean, link: RemoteLink): string | null {
  if (!remote || link === "up") return null;
  return link === "reconnecting"
    ? "Save waits until the connection is back"
    : "Save is unavailable: the connection was lost";
}

export function remoteLinkAttention(link: RemoteLink): Attention | null {
  if (link === "up") return null;
  // The words come from the shared map (#6159), so the badge says a dropped
  // link the same way the tab, the sidebar and the overlays do.
  return {
    tone: link === "reconnecting" ? "notice" : "error",
    label: connectionStateHeading(link),
  };
}

/** The host to name in a connection message: `host` from `user@host:port`. */
export function hostFromLabel(hostLabel: string | null): string | null {
  if (!hostLabel) return null;
  const afterUser = hostLabel.slice(hostLabel.lastIndexOf("@") + 1);
  const colon = afterUser.lastIndexOf(":");
  const host = colon > 0 ? afterUser.slice(0, colon) : afterUser;
  return host || null;
}

/** "The connection to build.example.com was lost." */
export function connectionLostReason(host: string | null): string {
  return `The connection to ${host ?? "the server"} was lost.`;
}

const PERMISSION_RE = /permission denied|eacces|\bnot permitted\b|access denied/i;
const CONNECTION_RE =
  /session not found|no such session|unknown session|channel (is )?closed|closed channel|not connected|connection (reset|closed|lost|aborted|refused)|broken pipe|disconnected|timed out|unexpected eof/i;

/** Typed backend codes that mean the server refused the write. */
const PERMISSION_CODES: ReadonlySet<string> = new Set(["permission_denied"]);
/** Typed backend codes that mean the link to the server is gone. */
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  "session_not_found",
  "sftp_session_not_found",
  "write_failed",
  "connection_lost",
  "agent_transport_closed",
]);

/** A save / load failure as the editor shows it: what did not happen, then why. */
export interface EditorFailure {
  /** What was tried: "save", "open", "reload". Retry is offered for a save. */
  verb: string;
  /** "Couldn't save app.conf" — never the error text. */
  title: string;
  /** The plain cause, one line. */
  reason: string;
  /** The server refused the write: a sudo retry may help. */
  permission: boolean;
  /** The link to the server is gone: Retry waits for it to come back. */
  connectionLost: boolean;
  /**
   * Why Retry cannot help yet ("Retry won't help until the permissions allow
   * it."), for a failure that lasts until something changes; `null` when Retry
   * may well help.
   */
  hint: string | null;
}

/**
 * The "Reconnect and retry" handler for `failure` (#8314, #8391): `onReconnect`
 * when the connection was lost and the session can be reconnected, else
 * `undefined`, so Retry is offered instead. The failed open and the failed save
 * both decide with this, so one cause always offers one action.
 */
export function reconnectActionFor(
  failure: Pick<EditorFailure, "connectionLost">,
  onReconnect: (() => void) | null | undefined
): (() => void) | undefined {
  return failure.connectionLost && onReconnect ? onReconnect : undefined;
}

/**
 * Whether Retry can help with `failure` (#8664): not when its hint says
 * "Retry won't help…". The failed open demotes Retry by this rule and the
 * failed save or reload hides it, so the hint and the button never disagree.
 */
export function retryCanHelp(failure: Pick<EditorFailure, "hint">): boolean {
  return failure.hint === null;
}

/**
 * The plain cause of a permission refusal, in the access the verb needed
 * (#8313): a save needs write access, an open or a reload read access.
 */
function permissionReason(verb: string): string {
  const access = verb === "save" ? "write" : "read";
  return `Permission denied: you don't have ${access} access to this file.`;
}

/** Where a failure came from, so its reason can name the connection. */
export interface FailureContext {
  /** The tab's file is remote. */
  remote: boolean;
  /** The link state at the time of the failure. */
  link: RemoteLink;
  /** The host to name, if known. */
  host: string | null;
}

/**
 * Describe a failed `verb` ("save", "open", "reload") of `fileName` in the
 * "Couldn't …" form (`docs/copy-style.md`, "Error toasts"). A permission
 * refusal and a lost connection get a plain cause; anything else shows the
 * error's first line.
 */
export function describeEditorFailure(
  verb: string,
  fileName: string,
  err: unknown,
  ctx: FailureContext
): EditorFailure {
  const raw = failureReason(err).description ?? "";
  const code = parseBackendError(err).code ?? "";
  const title = `Couldn't ${verb} ${fileName}`;
  if (PERMISSION_CODES.has(code) || PERMISSION_RE.test(raw)) {
    return {
      verb,
      title,
      reason: permissionReason(verb),
      permission: true,
      connectionLost: false,
      hint: permanentFailureHint(raw, { permission: true }),
    };
  }
  if (ctx.remote && (ctx.link !== "up" || CONNECTION_CODES.has(code) || CONNECTION_RE.test(raw))) {
    return {
      verb,
      title,
      reason: connectionLostReason(ctx.host),
      permission: false,
      connectionLost: true,
      hint: null,
    };
  }
  return {
    verb,
    title,
    reason: raw || "Something went wrong.",
    permission: false,
    connectionLost: false,
    hint: permanentFailureHint(raw),
  };
}

/** The remote metadata the change check compares. */
export interface RemoteStat {
  modified: string;
  size: number;
}

/** Whether the remote file's mtime or size moved away from `baseline`. */
export function remoteStatChanged(baseline: RemoteStat | null, current: RemoteStat): boolean {
  if (!baseline) return false;
  return baseline.modified !== current.modified || baseline.size !== current.size;
}
