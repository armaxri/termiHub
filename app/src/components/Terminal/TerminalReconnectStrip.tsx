import { useCallback, useEffect, useState } from "react";
import { Usb, WifiOff } from "lucide-react";
import { connectionIdentityForTabId, useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { useProjectedSessionLifecycle, useSessionAutoReconnect } from "@/store/useSessionLifecycle";
import { Button, PANE_NOTICE_ICON_SIZE, Spinner, Tooltip } from "@/components/ui";
import { LAST_ATTEMPT_PREFIX, reconnectAttemptLabel } from "@/utils/reconnectStatus";
import { t, tf } from "@/i18n/catalog";
import {
  disconnectCauseOf,
  dropTransportOf,
  reconnectDetailFor,
  reconnectHeadingFor,
  reconnectStatusFor,
  reconnectTargetOf,
} from "./dropCopy";
import { tabTitleForTabId } from "@/store/reconnectHelpers";
import { reconnectingHeading } from "@/utils/reconnectStatus";
import { serialDeviceName } from "@/utils/serialDeviceName";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import { ConnectErrorDetails, ConnectFailureCause, connectFailureCauseOf } from "./ConnectFailure";
import { TerminalFailureActions } from "./TerminalFailureActions";
import { backendFamilyFromSessionType } from "@/utils/connectionErrorHints";
import "./TerminalReconnectStrip.css";
import { connectionStateHeading, connectionVerb } from "@/utils/connectionStateCopy";
import { clock } from "@/utils/clock";

/** The one reconnect wording (#6159). */
const RECONNECTING = connectionStateHeading("reconnecting");
const STOP_RECONNECTING = connectionVerb("stopReconnecting");

interface TerminalReconnectStripProps {
  tabId: string;
  /**
   * The reconnect-trigger cause shown while a (non-loop) reconnect is in flight
   * (#2442), if any.
   */
  reconnectTriggerError?: string;
}

/** Prefix of the secondary line that says why the last attempt failed (#5395). */
export { LAST_ATTEMPT_PREFIX };

/** What the strip says the user's typing does while the loop is running. */
export const INPUT_PAUSED_NOTE = t("drop.note.typing");

/**
 * Why the strip waits for an unplugged serial device (#7454): it is not
 * present on this computer, or on the named remote agent. The agent link
 * itself is fine, so nothing here talks about the agent reattaching.
 */
function deviceMissingLine(agentId: string | undefined, viaAgent: boolean): string {
  if (!viaAgent) return t("drop.deviceWait.missingLocal");
  const agent = agentNamed(agentId);
  return agent
    ? tf("drop.deviceWait.missingOnAgent", { agent })
    : t("drop.deviceWait.missingOnUnknownAgent");
}

/**
 * The name of the remote agent `agentId`, if known. Read once per render: the
 * strip's wording does not tick, and an agent renamed mid-reconnect is not
 * worth a subscription.
 */
function agentNamed(agentId: string | undefined): string | undefined {
  if (!agentId) return undefined;
  return currentAgentsView().remoteAgents.find((a) => a.id === agentId)?.name || undefined;
}

/** `text` with its first letter in lower case, to follow a "; ". */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * Non-blocking reconnect strip (#5179): shown at the top of the terminal while a
 * reconnect is running, instead of the full-inset blurred overlay. The scrollback
 * underneath stays scrollable and selectable, so the user can read and copy the
 * last lines of the dropped session without cancelling the reconnect.
 *
 * Covers both the agentless auto-reconnect loop (#1962: countdown + attempt n/N
 * + Cancel, in its `waiting` and `connecting` phases, plus why the last attempt
 * failed, #5395) and a plain in-flight
 * reconnect (spinner + Stop). Terminal states (exhausted / failed / session
 * lost) keep the full {@link TerminalDisconnectOverlay}.
 *
 * Input: the dropped session has no backend while the loop runs, so keystrokes
 * typed into the terminal are not sent (never held for later). The strip says
 * so up front and, when a key is dropped anyway, emphasises the note while the
 * shared notice pulses and the announcer says what was not sent (#9117).
 */
export function TerminalReconnectStrip({
  tabId,
  reconnectTriggerError,
}: TerminalReconnectStripProps) {
  const auto = useSessionAutoReconnect(tabId);
  const cancelAutoReconnect = useAppStore((s) => s.cancelAutoReconnect);
  const retryAutoReconnectNow = useAppStore((s) => s.retryAutoReconnectNow);
  // Why the link dropped (#5831): the region keeps the end cause while the
  // loop runs, so the heading says "Server closed the connection" rather than
  // a generic "Connection lost" when the backend knows.
  const { endCause } = useProjectedSessionLifecycle(tabId);
  const waiting = auto?.phase === "waiting";
  // Waiting for an unplugged serial device (#7111): no countdown and no attempt
  // limit; the loop checks every second and reopens it once it is back.
  const waitingForDevice = waiting ? auto.waitingForDevice : undefined;
  // The loop drops typed input; a plain (agent) reconnect may not, so only the
  // loop variant makes the input claim.
  const inLoop = auto !== undefined;
  // What dropped decides the wording (#5619): a serial device, a network link
  // or a session on a termiHub remote agent. A tab's type never changes.
  const identity = connectionIdentityForTabId(tabId);
  const transport = dropTransportOf(identity);

  // Tick so the countdown stays live; only while a backoff window is open. A new
  // window (the strip stays mounted across attempts) re-reads the clock at once,
  // so the first frame never shows a countdown computed from a stale `now`.
  const nextAttemptAt = waiting && !waitingForDevice ? auto.nextAttemptAt : 0;
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    if (!nextAttemptAt) return;
    const tick = () => setNow(clock.now());
    tick();
    const id = clock.setInterval(tick, 500);
    return () => clock.clearInterval(id);
  }, [nextAttemptAt]);

  const handleCancel = useCallback(() => {
    cancelAutoReconnect(tabId);
  }, [tabId, cancelAutoReconnect]);

  const handleRetryNow = useCallback(() => {
    retryAutoReconnectNow(tabId);
  }, [tabId, retryAutoReconnectNow]);

  // A key the terminal did not send while the loop runs (#9117): the note is
  // emphasised from then on. The terminal reports the drop itself, so keys on
  // the strip (Cancel) and copy shortcuts never trip it.
  const [typedWhilePaused, setTypedWhilePaused] = useState(false);
  const handleInputDropped = useCallback(() => {
    if (inLoop) setTypedWhilePaused(true);
  }, [inLoop]);

  const attemptLabel =
    auto && !waitingForDevice
      ? // `attempt` counts the attempts already started: while waiting the
        // countdown is for the next one, while connecting it is the current one.
        reconnectAttemptLabel(waiting ? auto.attempt + 1 : auto.attempt, auto.maxAttempts)
      : null;
  const secondsLeft = waiting ? Math.max(0, Math.ceil((nextAttemptAt - now) / 1000)) : 0;

  // Why the last attempt failed (#5395), e.g. a different device on the port.
  const lastAttemptError = auto?.lastAttemptError;
  // The reason joins the announcement only when it changed since the strip last
  // saw it, so an attempt that fails the same way is not read out again. Kept
  // per (attempt, reason) so the countdown ticks never change what is spoken.
  const reasonKey = `${attemptLabel ?? ""}\u0000${lastAttemptError ?? ""}`;
  const [reasonNews, setReasonNews] = useState<{
    key: string;
    reason: string | undefined;
    speak: boolean;
  }>({ key: "", reason: undefined, speak: false });
  if (reasonNews.key !== reasonKey) {
    setReasonNews({
      key: reasonKey,
      reason: lastAttemptError,
      speak: !!lastAttemptError && lastAttemptError !== reasonNews.reason,
    });
  }
  // The failures shown, classified as on the connect screen (#8496).
  const family = backendFamilyFromSessionType(identity?.sessionType ?? "");
  const lastAttempt =
    lastAttemptError && !waitingForDevice ? connectFailureCauseOf(lastAttemptError, family) : null;
  // Announced in the words it is shown in.
  const reasonNote =
    reasonNews.speak && lastAttempt
      ? `${LAST_ATTEMPT_PREFIX} ${lastAttempt.hint?.text ?? lastAttempt.message}`
      : null;

  const cause = disconnectCauseOf({ transport, endCause });
  // What it reconnects to, named through the one reconnecting helper as on
  // every reconnect screen (#9782): "Reconnecting to db…".
  const target = reconnectTargetOf(
    identity,
    tabTitleForTabId(tabId),
    identity?.viaAgent ? agentNamed(identity.agentId) : undefined
  );
  // Waiting for a device leads with the device and why (#7454): the heading
  // names it, the status line says it is missing and where.
  const heading = waitingForDevice
    ? tf("drop.deviceWait.heading", { device: serialDeviceName(waitingForDevice) })
    : inLoop
      ? reconnectHeadingFor(transport, cause, target)
      : target
        ? reconnectingHeading(target)
        : RECONNECTING;
  // Retry now (#5831): only while a backoff window is open and the
  // desktop times the loop — an agent reopening its own port runs its attempts
  // itself. A wait for the device checks every second on its own (#7111).
  const canRetryNow = waiting && !waitingForDevice && !identity?.viaAgent;
  // What happens after the last attempt (#5831), in the status line's shared
  // tooltip (#8040: the note is one sentence; #9861: never a native title); an unbounded loop has no last
  // attempt, and a wait for the device uses none up (#7111).
  const afterLastAttempt =
    inLoop && !waitingForDevice && auto.maxAttempts > 0
      ? tf("drop.afterLastAttempt", { max: auto.maxAttempts })
      : null;
  // A serial device reads by its short name, the full path in a tooltip,
  // also when it hangs off a remote agent.
  const devicePath = identity?.sessionType === "serial" ? identity?.target : undefined;
  // An agent-hosted device that went away is a device drop, not an agent link
  // drop (#7454): it reads like a direct serial tab, with no reattach sentence.
  const detailTransport = transport === "agent" && cause === "device" ? "serial" : transport;
  // While it waits for the device, the status line already says it is missing:
  // the raw cause (an agent reports "Serial port … is not present.") is not a
  // third line that repeats it (#7484), but a collapsed Details under the note,
  // as a connect failure keeps its technical error (#9861). The status line's
  // tooltip names the device's full path.
  const shownTriggerError = waitingForDevice ? undefined : reconnectTriggerError;
  const deviceReason = waitingForDevice ? reconnectTriggerError : undefined;
  const statusTooltip = waitingForDevice || afterLastAttempt || undefined;
  // The note is one sentence (#8040): what survives the drop, then what
  // typing does meanwhile.
  const noteLead = waitingForDevice
    ? t("drop.deviceWait.reopens")
    : reconnectDetailFor(detailTransport, devicePath && serialDeviceName(devicePath));
  const typingClause = lowerFirst(INPUT_PAUSED_NOTE);
  const status = !auto
    ? reconnectStatusFor(transport)
    : waitingForDevice
      ? deviceMissingLine(identity?.agentId, identity?.viaAgent ?? false)
      : waiting && secondsLeft > 0
        ? `Retrying in ${secondsLeft}s · ${attemptLabel}`
        : `${RECONNECTING} · ${attemptLabel}`;

  // Why it reconnects, said like the last attempt's failure (#8496).
  const trigger = shownTriggerError ? connectFailureCauseOf(shownTriggerError, family) : null;
  const failure = lastAttempt ?? trigger;

  // Announce the state and each attempt change — never the per-second countdown.
  // A plain reconnect has no ticking text, so its status line is announced too.
  const announcement = inLoop
    ? [
        waitingForDevice ? `${heading}. ${status}` : `${heading} ${attemptLabel}.`,
        // The device wait's status line already says why (#7454).
        waitingForDevice ? null : reasonNote,
      ]
        .filter(Boolean)
        .join(" ")
    : `${heading} ${status}`;

  return (
    <TerminalPaneNotice
      onInputDropped={handleInputDropped}
      // The root id is shared with the session-end strip so the system-test
      // harness finds "the disconnect notice" for every variant.
      data-testid="terminal-disconnect-overlay"
      variant="strip"
      cause={cause}
      tone="warning"
      icon={
        waitingForDevice ? (
          <Usb size={PANE_NOTICE_ICON_SIZE} />
        ) : waiting ? (
          <WifiOff size={PANE_NOTICE_ICON_SIZE} />
        ) : (
          <Spinner size={PANE_NOTICE_ICON_SIZE} label={null} />
        )
      }
      heading={heading}
      status={status}
      statusProps={inLoop ? { "data-testid": "terminal-auto-reconnect-countdown" } : undefined}
      statusTooltip={inLoop ? statusTooltip : undefined}
      subheading={
        inLoop ? (
          <Tooltip content={devicePath} side="bottom" disabled={!devicePath || !!waitingForDevice}>
            <span data-testid="terminal-reconnect-detail">
              {noteLead};{" "}
              <span
                className={
                  typedWhilePaused
                    ? "terminal-reconnect-note__input terminal-reconnect-note__input--typed"
                    : "terminal-reconnect-note__input"
                }
                data-testid="terminal-reconnect-input-paused"
              >
                {typingClause}
              </span>
              {auto.onReconnectCommand && (
                <span data-testid="terminal-auto-reconnect-command">
                  {" "}
                  Will run <code>{auto.onReconnectCommand}</code> on reconnect.
                </span>
              )}
            </span>
          </Tooltip>
        ) : undefined
      }
      announce="polite"
      announcement={announcement}
      liveTestId="terminal-reconnect-strip-announcement"
      actions={
        // Literal testids per control, so the static testid scan (and the
        // system-test harness) sees each. Retry now resolves the wait, so it is
        // the primary action (#8040); Stop reconnecting ends it. After a failed
        // attempt the connect screen's Edit connection / Ping host follow, for
        // the same failure kind (#8496).
        <TerminalFailureActions
          tabId={tabId}
          kind={failure?.kind ?? "other"}
          offerEdit={failure !== null}
          lead={
            <>
              {canRetryNow && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleRetryNow}
                  data-testid="terminal-auto-reconnect-retry-now-btn"
                >
                  {t("drop.retryNow")}
                </Button>
              )}
              {waiting ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCancel}
                  data-testid="terminal-auto-reconnect-cancel-btn"
                >
                  {STOP_RECONNECTING}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCancel}
                  data-testid="terminal-disconnect-stop-btn"
                >
                  {STOP_RECONNECTING}
                </Button>
              )}
            </>
          }
          testIds={{
            edit: "terminal-reconnect-edit-btn",
            networkStep: "terminal-reconnect-network-step-btn",
          }}
        />
      }
    >
      {/* Why the last attempt failed (#5395) and why it is reconnecting
          (#2442), said as the connect screen says a failure (#8496). */}
      {lastAttempt && (
        <ConnectFailureCause
          cause={lastAttempt}
          lead={LAST_ATTEMPT_PREFIX}
          testId="terminal-reconnect-last-attempt-reason"
        />
      )}
      {trigger && (
        <ConnectFailureCause cause={trigger} testId="terminal-disconnect-trigger-error-box" />
      )}
      {deviceReason && (
        <div data-testid="terminal-reconnect-device-reason">
          <ConnectErrorDetails error={deviceReason} />
        </div>
      )}
    </TerminalPaneNotice>
  );
}
