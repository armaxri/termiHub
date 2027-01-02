import { useEffect, useId, useRef, useState } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui";
import { ConnectProgress } from "@/components/ui/ConnectProgress";
import { connectTypeLabel } from "@/utils/connectStages";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import { MAX_RECONNECT_ATTEMPTS } from "@/types/remoteDesktop";
import {
  LAST_ATTEMPT_PREFIX,
  reconnectAttemptLabel,
  reconnectingHeading,
} from "@/utils/reconnectStatus";
import {
  backendFamilyFromSessionType,
  connectionErrorHint,
  isEditableErrorKind,
  isHintLedErrorKind,
  isNetworkErrorKind,
  isRetryableErrorKind,
  isSelfExplainingErrorKind,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { t } from "@/i18n/catalog";
import { getPlatform } from "@/utils/platform";
import {
  ConnectErrorDetails,
  ConnectFailureActions,
  ConnectFailureCause,
  ConnectFailureHint,
  connectFailureCauseOf,
  restingConnectHeading,
  restingConnectPhase,
} from "@/components/Terminal/ConnectFailure";
import { SESSION_END_ICONS, SESSION_END_TONES } from "@/components/Terminal/sessionEndIcons";
import { ConnectTypeIcon } from "@/components/Terminal/ConnectTypeIcon";
import type { CredentialReentryParts } from "@/components/Terminal/CredentialReentry";
import {
  graphicalEndCause,
  sessionEndKindOf,
  type SessionEndKind,
} from "@/components/Terminal/dropCopy";
import { graphicalStages } from "./graphicalStages";
import {
  connectionStateHeading,
  connectionVerb,
  connectStageHeading,
  sessionEndedCause,
} from "@/utils/connectionStateCopy";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkStepButton } from "@/components/Terminal/NetworkStepButton";
import { AutoReconnectNote, reconnectGaveUpText } from "@/components/Terminal/AutoReconnectNote";
interface RemoteDesktopOverlayProps {
  /**
   * The tab the session runs in (#9544): a lost link on a connection with
   * Auto-reconnect off says so, with a link to the saved connection's switch.
   */
  tabId?: string;
  state: GraphicalSessionState;
  host: string;
  /** `"rdp"` or `"vnc"`, for the type chip. */
  protocol?: string;
  /**
   * `user@host` of the SSH gateway for a tunnelled session, else `null`
   * (#5626): adds the jump-host step and a "via SSH" chip.
   */
  via?: string | null;
  reconnectAttempt: number;
  /**
   * Epoch ms of the auto-reconnect loop's next re-dial while it waits out its
   * backoff (#9388), else `null`: the reconnecting overlay counts down to it
   * and offers Retry now.
   */
  nextAttemptAt?: number | null;
  /**
   * The failure message of a resting state; while reconnecting, why the
   * previous attempt failed (#9388).
   */
  message: string | null;
  /** Cancel an in-progress auto-reconnect (tears the session down). */
  onCancel: () => void;
  /** Skip the auto-reconnect loop's backoff and re-dial now (#9388). */
  onRetryNow?: () => void;
  /** Abort the initial connect while connecting / authenticating (#4298). */
  onCancelConnect: () => void;
  /** Manually (re)connect from a failed / dropped state. */
  onReconnect: () => void;
  /** Close the tab (#5377). */
  onCloseTab: () => void;
  /**
   * Open the saved connection's editor from a failed connect (#5377), or a
   * new one prefilled for a tab never saved (#10235); omitted hides it.
   */
  onEditConnection?: () => void;
  /** The edit action's words: Edit connection, or Edit as connection… (#10235). */
  editConnectionLabel?: string;
  /** Typed category of a failed connect (#5377). */
  errorKind?: ConnectionErrorKind;
  /**
   * An RDP connection's Security setting, so a refused security negotiation
   * says what to set instead (#7108).
   */
  securityMode?: string;
  /** The user aborted the connect or reconnect (#5377). */
  aborted?: boolean;
  /**
   * Inline credential re-entry, shown on an auth failure (#5377): its "Update
   * credentials" button leads the action row as the primary action, with Retry
   * secondary (#6481, #8465); the opened form goes in the body and its
   * Reconnect replaces Retry. Build it with `primary` so its button is the
   * filled, focused one.
   */
  credentialReentry?: CredentialReentryParts;
  /**
   * Whether this tab is the active (visible) one. Moves focus to **Reconnect**
   * when a resting failure / closed state appears (#4514); background tabs
   * never steal focus.
   */
  isActive?: boolean;
}

/**
 * The cause line of a dropped or closed session (#7113). Every ended state has
 * the one heading, "Session ended" (#6159); this line says what ended it: the
 * server's or backend's reason when given, else the server that ended the
 * session, the user's own Disconnect, or a lost connection.
 */
function restingCause(state: GraphicalSessionState, message: string | null, host: string): string {
  // A spent budget (#9544): the note says how often termiHub tried, so the
  // cause line says what was lost; the last error follows as its own cause
  // line (#9886).
  if (giveUpReason(message) !== null) return sessionEndedCause("lost", null, host);
  switch (state) {
    case "serverClosed":
      return sessionEndedCause("server", message, host);
    case "closed":
      // A non-aborted close is the toolbar's Disconnect.
      return sessionEndedCause("user", message, host);
    default:
      return sessionEndedCause("lost", message, host);
  }
}

/** The backend's give-up message: `Reconnect failed after N attempts[: reason]`. */
const GIVE_UP_MESSAGE = /^Reconnect failed after \d+ attempts(?:: ([\s\S]*))?$/;

/**
 * The last attempt's error in the backend's give-up message (#9544), `""`
 * when it named none, or `null` when `message` is not a give-up message.
 */
function giveUpReason(message: string | null): string | null {
  const match = message ? GIVE_UP_MESSAGE.exec(message.trim()) : null;
  return match ? (match[1]?.trim() ?? "") : null;
}

/**
 * The session-end kind of an ended remote desktop (#8279), so its hero draws
 * the icon and tone a terminal's notice draws for the same cause
 * (`SESSION_END_ICONS`, `SESSION_END_TONES`): the unplug when the user
 * disconnected, wifi-off for a lost link, the clean-end check when the server
 * ended the session on purpose. Never the failure octagon, which means a
 * connect that failed, nor the power glyph, which means switching something
 * on or off.
 */
function endedSessionEndKind(state: GraphicalSessionState): SessionEndKind {
  return sessionEndKindOf(graphicalEndCause(state));
}

/**
 * Whether the backoff window ending at `nextAttemptAt` is still open: it
 * closes on its own when the time comes, so Retry now goes once the attempt
 * runs, as on the terminal reconnect strip (#9388).
 */
function useWaitOpen(nextAttemptAt: number | null): boolean {
  const [closedFor, setClosedFor] = useState<number | null>(null);
  useEffect(() => {
    if (nextAttemptAt === null) return;
    const close = () => setClosedFor(nextAttemptAt);
    const id = clock.setTimeout(close, Math.max(0, nextAttemptAt - clock.now()));
    return () => clock.clearTimeout(id);
  }, [nextAttemptAt]);
  return nextAttemptAt !== null && closedFor !== nextAttemptAt;
}

/**
 * The one shared set of connection-state overlays for graphical remote-desktop
 * sessions (#1680): connecting (with Cancel, #4298), reconnecting while the
 * backend auto-reconnect loop is retrying (#3364) — worded and equipped like a
 * terminal tab's reconnect strip (#3730, #6159, #9388: "Reconnecting…",
 * "Attempt n of N · next try in Ns", the last attempt's reason, Retry now,
 * Stop reconnecting and Edit connection) — a failed or aborted connect, which rests on the
 * terminal's failure screen (#5377: humanised reason, Retry, Edit connection,
 * Close tab, and credential re-entry for a rejected password) — and the
 * dropped / close resting states (Reconnect and Close tab).
 * `disconnected` means no retry is running — Auto-Reconnect is off, its budget
 * is spent, or the drop was non-retryable — so it gets the manual prompt.
 * `serverClosed` means the server ended the session on purpose (a remote logoff
 * or an admin disconnect, #4321): never auto-reconnected, manual prompt. Returns
 * `null` while the session is active so the canvas shows through.
 */
export function RemoteDesktopOverlay({
  tabId,
  state,
  host,
  protocol = "rdp",
  via = null,
  reconnectAttempt,
  nextAttemptAt = null,
  message,
  onCancel,
  onRetryNow,
  onCancelConnect,
  onReconnect,
  onCloseTab,
  onEditConnection,
  editConnectionLabel,
  errorKind = "other",
  securityMode,
  aborted = false,
  credentialReentry,
  isActive = false,
}: RemoteDesktopOverlayProps) {
  const messageId = useId();
  // The ring's elapsed readout counts from when this overlay first showed.
  const startedAt = useRef(clock.now()).current;
  const waiting = useWaitOpen(state === "reconnecting" ? nextAttemptAt : null);
  if (state === "active" || state === "resizing") return null;

  const common = {
    target: host,
    typeLabel: connectTypeLabel(protocol),
    typeIcon: <ConnectTypeIcon type={protocol} />,
    details: via ? [`via SSH ${via}`] : undefined,
    startedAt,
  };

  if (state === "connecting" || state === "authenticating") {
    const status =
      state === "authenticating"
        ? "Authenticating"
        : via
          ? `Signing in to the jump host ${via}`
          : "Establishing connection";
    // The headline follows the stepper (#5836), worded like a terminal's (#9389).
    const heading = connectStageHeading(
      host,
      state === "authenticating" ? "authenticate" : "connect"
    );
    return (
      <div className="rd-overlay" data-testid="remote-desktop-overlay-connecting">
        <ConnectProgress
          {...common}
          phase="connecting"
          heading={heading}
          stages={graphicalStages(
            state === "authenticating" ? "authenticate" : "connect",
            via !== null
          )}
          status={status}
          announcement={`${heading} ${status}`}
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
              onClick={onCancelConnect}
              data-testid="remote-desktop-cancel-connect"
            >
              {connectionVerb("abort")}
            </Button>
          }
        />
      </div>
    );
  }

  if (state === "reconnecting") {
    // The terminal reconnect strip's content and actions (#9388): when the
    // next attempt comes, why the last one failed, and Retry now, Stop
    // reconnecting and Edit connection, in that order.
    const attempt = reconnectAttemptLabel(reconnectAttempt, MAX_RECONNECT_ATTEMPTS);
    const family = backendFamilyFromSessionType(protocol);
    const lastAttempt = message
      ? connectFailureCauseOf(message, family, errorKind === "other" ? {} : { kind: errorKind })
      : null;
    // A busy screen shows no host chip, so the headline names the host (#9771).
    const heading = reconnectingHeading(host);
    // Announced in the words it is shown in, with each attempt.
    const reasonNote = lastAttempt
      ? `${LAST_ATTEMPT_PREFIX} ${lastAttempt.hint?.text ?? lastAttempt.message}`
      : null;
    return (
      <div className="rd-overlay" data-testid="remote-desktop-overlay-reconnecting">
        <ConnectProgress
          {...common}
          phase="retrying"
          heading={heading}
          attempt={{
            current: Math.max(1, reconnectAttempt),
            max: MAX_RECONNECT_ATTEMPTS,
            ...(waiting && nextAttemptAt !== null ? { nextAttemptAt } : {}),
          }}
          announcement={[`${heading} ${attempt}`, reasonNote].filter(Boolean).join(". ")}
          timeTestId="remote-desktop-reconnect-countdown"
          actions={
            <ConnectFailureActions
              lead={
                <>
                  {/* Retry now resolves the wait, so it is the primary action. */}
                  {waiting && onRetryNow && (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                      onClick={onRetryNow}
                      data-testid="remote-desktop-retry-now"
                    >
                      {t("drop.retryNow")}
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
                    onClick={onCancel}
                    data-testid="remote-desktop-stop-reconnecting"
                  >
                    {connectionVerb("stopReconnecting")}
                  </Button>
                </>
              }
              // After a failed attempt the connect screen's Ping host and
              // Edit connection follow, for the same failure kind.
              afterRetry={
                lastAttempt && !via ? (
                  <NetworkStepButton
                    errorKind={lastAttempt.kind}
                    host={host}
                    testId="remote-desktop-reconnect-network-step"
                  />
                ) : undefined
              }
              onEdit={lastAttempt ? onEditConnection : undefined}
              editLabel={editConnectionLabel}
              testIds={{ edit: "remote-desktop-reconnect-edit" }}
            />
          }
        >
          {lastAttempt && (
            <ConnectFailureCause
              cause={lastAttempt}
              lead={LAST_ATTEMPT_PREFIX}
              testId="remote-desktop-reconnect-last-attempt-reason"
              align="center"
            />
          )}
        </ConnectProgress>
      </div>
    );
  }

  // A failed or user-aborted connect rests on the terminal's failure screen
  // (#5377): humanised reason, Retry, Edit connection and Close tab.
  if (state === "connectFailed" || state === "authFailed" || (state === "closed" && aborted)) {
    const kind: ConnectionErrorKind = state === "authFailed" ? "auth" : errorKind;
    const family = backendFamilyFromSessionType(protocol);
    const phase = restingConnectPhase(state === "closed", kind);
    const heading = restingConnectHeading(phase, kind, family);
    // An abort is the user's choice, not an error: the heading says it once,
    // with no error box or announcement repeating it (#8041).
    const error = phase === "aborted" ? "" : (message ?? "");
    const hint =
      phase === "aborted"
        ? null
        : connectionErrorHint(family, kind, getPlatform(), { securityMode });
    // A rejected sign-in says its reason once, in the hint (#6481); like a
    // network failure's OS detail (#5183), the server's own words go behind
    // "Details". So do the TLS library's words, the RDP helper's path and
    // build instructions, and the server's security offer, which their hint
    // explains (#6590). A timeout's raw text too: its heading and hint say it
    // (#7900).
    const detailsOnly =
      (phase === "failed" || phase === "timeout") &&
      error !== "" &&
      (isHintLedErrorKind(kind, hint) || (kind === "auth" && hint !== null));
    // A rejected certificate is the user's own decision: the heading and hint
    // say it once, as for a rejected SSH host key (#5662, #6590).
    const selfExplaining = phase === "failed" && isSelfExplainingErrorKind(kind);
    const certificateRejected = phase === "failed" && kind === "host-key-rejected";
    // After a rejected sign-in the fix is new credentials, so "Update
    // credentials" is the primary, focused action and Retry, which would send
    // the same ones again, is secondary (#6481).
    const reentry = kind === "auth" ? credentialReentry : undefined;
    const reentryShown = Boolean(reentry?.openButton ?? reentry?.form);
    // The opened form's Reconnect is the one retry (#8465).
    const reentryFormOpen = Boolean(reentry?.form);
    // The reason is announced in the words it is shown in: the hint when the
    // raw text is hidden, except a network failure's, whose OS detail is the
    // reason (#5183).
    const spokenByHint = selfExplaining || (detailsOnly && !isNetworkErrorKind(kind));
    const spokenReason = spokenByHint && hint ? hint.text : error;
    const canEdit = phase !== "aborted" && isEditableErrorKind(kind);
    return (
      <div className="rd-overlay" data-testid="remote-desktop-overlay-error">
        <ConnectProgress
          {...common}
          phase={phase}
          heading={heading}
          error={detailsOnly || selfExplaining || !error ? undefined : error}
          announcement={[`${heading}.`, `${host}:`, spokenReason].join(" ").trim()}
          autoFocusPrimaryAction={isActive}
          timeText=""
          actions={
            <>
              {certificateRejected && (
                // A deliberate reject is not a failure a retry fixes: offer to
                // review the certificate again — reconnecting re-opens the
                // trust prompt — like a rejected SSH host key (#5185, #6590).
                <Button
                  size="sm"
                  variant="primary"
                  icon={<ShieldCheck size={ICON_SIZE.sm} />}
                  onClick={onReconnect}
                  data-testid="remote-desktop-review-certificate"
                >
                  {t("connection.action.reviewCertificate")}
                </Button>
              )}
              <ConnectFailureActions
                // No Retry beside Review certificate, nor for a missing or
                // damaged helper a retry can never fix (#6590).
                onRetry={
                  certificateRejected || !isRetryableErrorKind(kind) || reentryFormOpen
                    ? undefined
                    : onReconnect
                }
                onEdit={canEdit ? onEditConnection : undefined}
                editLabel={editConnectionLabel}
                onClose={onCloseTab}
                // "Update credentials" leads a rejected sign-in's row (#8465).
                lead={reentry?.openButton}
                retrySecondary={reentryShown}
                // A host that is not there is pinged or looked up (#6833),
                // after Retry so Enter retries (#7113); a tunnelled host is
                // the gateway's to reach.
                afterRetry={
                  via ? undefined : (
                    <NetworkStepButton
                      errorKind={kind}
                      host={host}
                      testId="remote-desktop-network-step"
                    />
                  )
                }
                testIds={{
                  retry: "remote-desktop-retry",
                  edit: "remote-desktop-edit",
                  close: "remote-desktop-close-tab",
                }}
              />
            </>
          }
        >
          <ConnectFailureHint hint={hint} />
          {reentry?.form}
          {detailsOnly && <ConnectErrorDetails error={error} />}
        </ConnectProgress>
      </div>
    );
  }

  // Resting states of a session that was up: dropped (no retry running),
  // server closed, closed. The same circled hero and type / host chips as
  // every other state (#8478), with the session-end glyph in its cause's tone.
  const closed = state === "serverClosed" || state === "closed";
  const endKind = endedSessionEndKind(state);
  const EndIcon = SESSION_END_ICONS[endKind];
  const heading = connectionStateHeading("ended");
  const cause = restingCause(state, message, host);
  // Only a lost link can be explained by the Auto-reconnect switch or a spent
  // budget (#9544); "You disconnected" and "The server ended the session"
  // were never retried.
  const lostLink = state === "disconnected";
  const gaveUpAttempts =
    lostLink && reconnectAttempt >= MAX_RECONNECT_ATTEMPTS ? reconnectAttempt : undefined;
  const lastError = lostLink ? giveUpReason(message) : null;
  // A spent budget rests on the terminal's gave-up screen (#9886): the last
  // attempt's cause in plain words, and the reconnecting screen's Ping host and
  // Edit connection after Reconnect, so the user can fix what kept failing.
  const lastFailure = lastError
    ? connectFailureCauseOf(
        lastError,
        backendFamilyFromSessionType(protocol),
        errorKind === "other" ? {} : { kind: errorKind }
      )
    : null;
  return (
    <div className="rd-overlay" data-testid="remote-desktop-overlay-error">
      <ConnectProgress
        {...common}
        phase="ended"
        heading={heading}
        badgeIcon={
          <EndIcon
            size={ICON_SIZE.xl}
            className={`rd-overlay__icon rd-overlay__icon--${SESSION_END_TONES[endKind]}`}
            data-testid={`remote-desktop-end-icon-${endKind}`}
          />
        }
        // Failures the user must act on interrupt; an intentional close
        // (server logoff, closed) is a polite state change (#4514).
        announce={closed ? "polite" : "assertive"}
        announcement={[
          `${heading}.`,
          cause,
          gaveUpAttempts && reconnectGaveUpText(gaveUpAttempts),
          lastFailure && (lastFailure.hint?.text ?? lastFailure.message),
        ]
          .filter(Boolean)
          .join(" ")}
        describedBy={messageId}
        autoFocusPrimaryAction={isActive}
        timeText=""
        actions={
          <ConnectFailureActions
            // Reconnect is what an ended session most likely wants: the
            // primary, focused action (#7113).
            lead={
              <Button
                variant="primary"
                size="sm"
                icon={<RefreshCw size={ICON_SIZE.sm} />}
                onClick={onReconnect}
                data-testid="remote-desktop-reconnect"
              >
                {connectionVerb("reconnect")}
              </Button>
            }
            // After a spent budget, the failure's next steps follow, as on the
            // reconnecting screen (#9886); a tunnelled host is the gateway's.
            afterRetry={
              lastFailure && !via ? (
                <NetworkStepButton
                  errorKind={lastFailure.kind}
                  host={host}
                  testId="remote-desktop-ended-network-step"
                />
              ) : undefined
            }
            onEdit={lastFailure ? onEditConnection : undefined}
            editLabel={editConnectionLabel}
            onClose={onCloseTab}
            testIds={{ edit: "remote-desktop-ended-edit", close: "remote-desktop-close-tab" }}
          />
        }
      >
        {/* A plain sentence, in body text: the cause, not a raw error dump. */}
        <div id={messageId} className="rd-overlay__sub" data-testid="remote-desktop-ended-cause">
          {cause}
        </div>
        <AutoReconnectNote
          tabId={tabId}
          linkDrop={lostLink}
          gaveUpAttempts={gaveUpAttempts}
          testIdPrefix="remote-desktop"
        />
        {lastFailure && (
          <ConnectFailureCause
            cause={lastFailure}
            testId="remote-desktop-ended-last-error"
            align="center"
          />
        )}
      </ConnectProgress>
    </div>
  );
}
