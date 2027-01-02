/**
 * Shared pieces of the connect-failure screen (#5183, #5377): the humanised
 * hint, the collapsed technical "Details" disclosure, and the Retry / Edit
 * connection / Close tab actions. Terminal, remote-desktop (VNC/RDP) and
 * file-browser (FTP) tabs render them inside {@link ConnectProgress} so every
 * connection type fails, aborts and retries with the same words and buttons.
 */
import type { ReactNode } from "react";
import { Copy, Pencil, X } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "@/components/ui/Button";
import { toast, Disclosure } from "@/components/ui";
import type { ConnectProgressPhase } from "@/components/ui/ConnectProgress";
import {
  connectionErrorHeading,
  connectionErrorHint,
  connectionErrorKindFromCode,
  type BackendFamily,
  type ConnectionErrorHint,
  type ConnectionErrorHintContext,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { parseBackendError } from "@/utils/backendErrorCode";
import { getPlatform } from "@/utils/platform";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TerminalConnectionOverlay.css";
import { connectionStateHeading, connectionVerb } from "@/utils/connectionStateCopy";

/**
 * Copy a suggested fix command to the clipboard so the user can paste and run it
 * instead of retyping it by hand (#1829). Returns the promise so the Button drives
 * its success flash; a rejection surfaces via the Button's error toast.
 */
export async function copyCommand(command: string): Promise<void> {
  await writeClipboard(command);
  // toast-policy: no-in-place-surface — the command is on the clipboard
  toast.success("Command copied to clipboard");
}

/** Copy the raw backend error so it can be pasted into a bug report (#5183). */
export async function copyError(error: string): Promise<void> {
  await writeClipboard(error);
  // toast-policy: no-in-place-surface — the details are on the clipboard
  toast.success(t("connection.details.copied"));
}

/**
 * The technical backend error of a network failure, kept available but
 * secondary to the plain-language hint (#5183): a collapsed "Details"
 * disclosure with a copy action.
 */
export function ConnectErrorDetails({ error }: { error: string }) {
  return (
    <Disclosure
      className="terminal-connection-overlay__details"
      data-testid="terminal-connection-error-details"
      summary={t("connection.details.show")}
    >
      <div className="terminal-connection-overlay__command-row">
        <code className="terminal-connection-overlay__hint-code">{error}</code>
        <Button
          variant="ghost"
          iconOnly
          size="sm"
          icon={<Copy size={ICON_SIZE.sm} aria-hidden />}
          aria-label={t("connection.details.copy")}
          tooltip={t("connection.details.copy")}
          data-testid="terminal-connection-error-copy-btn"
          onClick={() => copyError(error)}
        />
      </div>
    </Disclosure>
  );
}

/**
 * A suggested shell command shown on the failure screen, with a copy affordance
 * (#1829): the command text is selectable, and a ghost icon button copies it to
 * the clipboard with a success toast. Reuses the pattern established for the
 * X-server setup dialog (#1819).
 */
export function CommandBlock({ command, testId }: { command: string; testId?: string }) {
  return (
    <div className="terminal-connection-overlay__command-row">
      <code className="terminal-connection-overlay__hint-code">{command}</code>
      <Button
        variant="ghost"
        iconOnly
        size="sm"
        icon={<Copy size={ICON_SIZE.sm} aria-hidden />}
        aria-label="Copy command"
        tooltip="Copy command"
        data-testid={testId}
        onClick={() => copyCommand(command)}
      />
    </div>
  );
}

/** The plain-language hint for a failure (a panel when it has a title or command). */
export function ConnectFailureHint({
  hint,
  copyTestId,
}: {
  hint: ConnectionErrorHint | null;
  copyTestId?: string;
}) {
  if (!hint) return null;
  if (hint.title || hint.command) {
    return (
      <div className="terminal-connection-overlay__hint">
        {hint.title && <p className="terminal-connection-overlay__hint-title">{hint.title}</p>}
        <p>{hint.text}</p>
        {hint.command && <CommandBlock command={hint.command} testId={copyTestId} />}
      </div>
    );
  }
  return <p className="terminal-connection-overlay__hint-text">{hint.text}</p>;
}

/** Why a connect or reconnect failed, as a failure screen shows it (#8496). */
export interface ConnectFailureCauseInfo {
  /** The failure kind, from the backend's machine code. */
  kind: ConnectionErrorKind;
  /** The backend's own words, without the machine code marker. */
  message: string;
  /** The plain-language hint for the kind, or `null` when none applies. */
  hint: ConnectionErrorHint | null;
}

/**
 * Classify a failure's backend `error` for a `family` connection (#8496): its
 * kind from the locale-independent code marker (or `kind` when the caller
 * already knows it, such as a rejected sign-in), the message without the
 * marker, and the hint the connect screen shows for that kind.
 */
export function connectFailureCauseOf(
  error: string,
  family: BackendFamily,
  options: { kind?: ConnectionErrorKind; context?: ConnectionErrorHintContext } = {}
): ConnectFailureCauseInfo {
  const parsed = parseBackendError(error);
  const kind = options.kind ?? connectionErrorKindFromCode(parsed.code, parsed.authFailure);
  // The methods a server accepts name themselves in the hint (#8842).
  const context = parsed.authFailure
    ? { ...options.context, acceptedAuthMethods: parsed.authFailure.acceptedMethods }
    : options.context;
  return {
    kind,
    message: parsed.message,
    hint: connectionErrorHint(family, kind, getPlatform(), context),
  };
}

/** Props for {@link ConnectFailureCause}. */
export interface ConnectFailureCauseProps {
  cause: ConnectFailureCauseInfo;
  /** Words before the cause, such as "Last attempt:" while reconnecting. */
  lead?: string;
  /** The root's test id. */
  testId?: string;
  /** The id of the one-line cause, for an `aria-describedby`. */
  textId?: string;
  /**
   * How the block sits in its surface (#10075): `"start"` (default) for the
   * left-aligned session-end and reconnect strips; `"center"` inside a centred
   * overlay, where the cause and its Details follow the overlay's column like
   * the connect screen's hint does.
   */
  align?: "start" | "center";
}

/**
 * The cause of a failure, said one way on every failure screen (#8496): the
 * one-line hint with the backend's words behind "Details", or, for a failure
 * no hint covers, the backend's words as that one line. The session-end and
 * reconnect strips show it like the connect screen does; a centred overlay
 * passes `align="center"` so it follows the overlay's column (#10075).
 */
export function ConnectFailureCause({
  cause,
  lead,
  testId,
  textId,
  align = "start",
}: ConnectFailureCauseProps) {
  const { hint, message } = cause;
  const shown: ConnectionErrorHint = hint ?? { text: message };
  const line = lead ? { ...shown, text: `${lead} ${shown.text}` } : shown;
  return (
    <div
      className={
        align === "center"
          ? "terminal-failure-cause terminal-failure-cause--centered"
          : "terminal-failure-cause"
      }
      data-testid={testId}
    >
      <div id={textId} className="terminal-failure-cause__line">
        <ConnectFailureHint hint={line} />
      </div>
      {hint && message && <ConnectErrorDetails error={message} />}
    </div>
  );
}

/** The resting phase of a connect that ended: aborted, timed out, or failed. */
export function restingConnectPhase(
  aborted: boolean,
  kind: ConnectionErrorKind
): Extract<ConnectProgressPhase, "failed" | "timeout" | "aborted"> {
  if (aborted) return "aborted";
  return kind === "timeout" ? "timeout" : "failed";
}

/**
 * The heading of a resting connect screen — the same words as the
 * {@link ConnectProgress} defaults, with a refused / unreachable / unresolvable
 * host (#5183) or a missing container / serial port on `family` (#6631)
 * naming itself.
 */
export function restingConnectHeading(
  phase: Extract<ConnectProgressPhase, "failed" | "timeout" | "aborted">,
  kind: ConnectionErrorKind,
  family: BackendFamily = "unknown"
): string {
  switch (phase) {
    case "aborted":
      return t("connection.heading.aborted");
    case "timeout":
      return t("connection.heading.timeout");
    case "failed":
      return connectionErrorHeading(kind, family) ?? connectionStateHeading("failed");
  }
}

/** Props for {@link ConnectFailureActions}. */
export interface ConnectFailureActionsProps {
  /**
   * Start a fresh connect attempt; omitted hides the action, for a failure a
   * retry cannot fix or one with its own primary action (#6590).
   */
  onRetry?: () => void;
  /** Open the saved connection's editor; omitted hides the action. */
  onEdit?: () => void;
  /**
   * The edit action's words where the thing edited is not a connection, such
   * as an agent's setup ("Edit agent…", #8519). Defaults to "Edit connection".
   */
  editLabel?: string;
  /**
   * Close the tab; omitted hides the action, for a strip in a live tab that
   * has its own dismiss control (#8496).
   */
  onClose?: () => void;
  /** Test ids of the buttons it shows. */
  testIds: { retry?: string; edit?: string; close?: string };
  /**
   * Show Retry as a secondary action because another control on the screen is
   * the fix (credential re-entry after a rejected sign-in, #6481).
   */
  retrySecondary?: boolean;
  /**
   * The primary action that comes before Retry because it is the fix: "Update
   * credentials" after a rejected sign-in (#8465), with `retrySecondary`. It is
   * then the first action, so it takes focus.
   */
  lead?: ReactNode;
  /**
   * Actions that follow Retry and come before Edit connection, as on a
   * terminal's failure screen: the network step (Ping host, Look up host,
   * #6833), and Open Settings for a default shell that cannot start (#8642).
   * Retry stays ahead of them, so without a `lead` it is the one that takes
   * focus (#7113).
   */
  afterRetry?: ReactNode;
  /**
   * Edit connection is the fix, so it comes first as the primary action and
   * takes focus (a shell that exited at once, #8753); the strip's own
   * actions (`lead`) follow it.
   */
  editPrimary?: boolean;
}

/**
 * The resting-screen actions, worded and styled exactly like a terminal tab's
 * (#5377): an optional lead action such as **Update credentials** (#8465),
 * **Retry** (primary unless `retrySecondary`), **Edit connection** for a saved
 * connection, and **Close tab** (when `onClose` is given).
 */
export function ConnectFailureActions({
  onRetry,
  onEdit,
  editLabel,
  onClose,
  testIds,
  retrySecondary = false,
  lead,
  afterRetry,
  editPrimary = false,
}: ConnectFailureActionsProps) {
  const edit = onEdit && (
    <Button
      size="sm"
      variant={editPrimary ? "primary" : "secondary"}
      icon={<Pencil size={ICON_SIZE.sm} />}
      onClick={onEdit}
      data-testid={testIds.edit}
    >
      {editLabel ?? t("connection.action.edit")}
    </Button>
  );
  return (
    <>
      {editPrimary && edit}
      {lead}
      {onRetry && (
        <Button
          size="sm"
          variant={retrySecondary ? "secondary" : "primary"}
          icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
          onClick={onRetry}
          data-testid={testIds.retry}
        >
          {connectionVerb("retry")}
        </Button>
      )}
      {afterRetry}
      {!editPrimary && edit}
      {onClose && (
        <Button
          size="sm"
          variant="ghost"
          icon={<X size={ICON_SIZE.sm} />}
          onClick={onClose}
          data-testid={testIds.close}
        >
          {t("connection.action.closeTab")}
        </Button>
      )}
    </>
  );
}
