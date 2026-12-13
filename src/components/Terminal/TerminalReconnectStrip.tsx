import { useCallback, useEffect, useRef, useState } from "react";
import { Usb, WifiOff } from "lucide-react";
import { connectionIdentityForTabId, useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { useProjectedSessionLifecycle, useSessionAutoReconnect } from "@/store/useSessionLifecycle";
import { Button, LiveRegion, Spinner, TOAST_AVOID_PROPS } from "@/components/ui";
import { reconnectAttemptLabel } from "@/utils/reconnectStatus";
import { t, tf } from "@/i18n/catalog";
import {
  disconnectCauseOf,
  dropTransportOf,
  reconnectDetailFor,
  reconnectHeadingFor,
  reconnectStatusFor,
} from "./dropCopy";
import { serialDeviceName } from "@/utils/serialDeviceName";
import { useTopNoticeInset } from "./topNoticeInset";
import { ICON_SIZE } from "@/components/ui/iconSize";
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
export const LAST_ATTEMPT_PREFIX = "Last attempt:";

/** What the strip says the user's typing does while the loop is running. */
export const INPUT_PAUSED_NOTE = "Typing is paused until the session reconnects.";

/**
 * Why the strip waits for an unplugged serial device (#7454): it is not
 * present on this computer, or on the named remote agent. The agent link
 * itself is fine, so nothing here talks about the agent reattaching.
 */
function deviceMissingLine(agentId: string | undefined, viaAgent: boolean): string {
  if (!viaAgent) return t("drop.deviceWait.missingLocal");
  // The name is read once per render: the wait does not tick, and an agent
  // renamed mid-wait is not worth a subscription.
  const agent = agentId
    ? currentAgentsView().remoteAgents.find((a) => a.id === agentId)
    : undefined;
  return agent?.name
    ? tf("drop.deviceWait.missingOnAgent", { agent: agent.name })
    : t("drop.deviceWait.missingOnUnknownAgent");
}

/**
 * Whether a keydown is "typing" — a key the user expects to reach the shell.
 * Modifier shortcuts (copy, select-all, app shortcuts) and bare modifiers are
 * not, so selecting and copying the scrollback never trips the nudge.
 */
function isTypingKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key.length === 1) return true;
  return e.key === "Enter" || e.key === "Backspace" || e.key === "Delete" || e.key === "Tab";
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
 * typed into the terminal are discarded — as they were behind the old overlay.
 * The strip says so up front and, when the user types anyway, highlights the
 * note and announces it once, so typing never silently goes nowhere.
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
  const stripRef = useRef<HTMLDivElement>(null);
  // The terminal search bar opens below the strip, not over Cancel / Stop.
  useTopNoticeInset(stripRef);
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

  // Typing into this tab's terminal while the loop runs: flag it so the note is
  // emphasised and announced. Scoped to the strip's own terminal slot
  // and excluding the strip itself, so Cancel's keyboard use never trips it.
  const [typedWhilePaused, setTypedWhilePaused] = useState(false);
  useEffect(() => {
    if (!inLoop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const strip = stripRef.current;
      const slot = strip?.closest(".terminal-container") ?? strip?.parentElement;
      const target = e.target;
      if (!strip || !slot || !(target instanceof Node)) return;
      if (!slot.contains(target) || strip.contains(target)) return;
      if (isTypingKey(e)) setTypedWhilePaused(true);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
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
  const reasonNote =
    reasonNews.speak && lastAttemptError ? `${LAST_ATTEMPT_PREFIX} ${lastAttemptError}` : null;

  const cause = disconnectCauseOf({ transport, endCause });
  // Waiting for a device leads with the device and why (#7454): the heading
  // names it, the status line says it is missing and where.
  const heading = waitingForDevice
    ? tf("drop.deviceWait.heading", { device: serialDeviceName(waitingForDevice) })
    : inLoop
      ? reconnectHeadingFor(transport, cause)
      : RECONNECTING;
  // Retry now (#5831, R-164): only while a backoff window is open and the
  // desktop times the loop — an agent reopening its own port runs its attempts
  // itself. A wait for the device checks every second on its own (#7111).
  const canRetryNow = waiting && !waitingForDevice && !identity?.viaAgent;
  // What happens after the last attempt (#5831, R-164); an unbounded loop has
  // no last attempt, and a wait for the device uses none up (#7111).
  const afterLastAttempt =
    inLoop && !waitingForDevice && auto.maxAttempts > 0
      ? tf("drop.afterLastAttempt", { max: auto.maxAttempts })
      : null;
  // A serial device reads by its short name, the full path in a tooltip (R-072),
  // also when it hangs off a remote agent.
  const devicePath = identity?.sessionType === "serial" ? identity?.target : undefined;
  // An agent-hosted device that went away is a device drop, not an agent link
  // drop (#7454): it reads like a direct serial tab, with no reattach sentence.
  const detailTransport = transport === "agent" && cause === "device" ? "serial" : transport;
  const inputPausedNote = waitingForDevice ? t("drop.deviceWait.typingPaused") : INPUT_PAUSED_NOTE;
  // While it waits for the device, the status line already says it is missing:
  // the raw cause (an agent reports "Serial port … is not present.") moves into
  // the status line's tooltip, beside the full path, instead of a third line
  // that repeats it (#7484).
  const shownTriggerError = waitingForDevice ? undefined : reconnectTriggerError;
  const statusTitle = waitingForDevice
    ? [waitingForDevice, reconnectTriggerError].filter(Boolean).join("\n")
    : undefined;
  const status = !auto
    ? reconnectStatusFor(transport)
    : waitingForDevice
      ? deviceMissingLine(identity?.agentId, identity?.viaAgent ?? false)
      : waiting && secondsLeft > 0
        ? `Retrying in ${secondsLeft}s · ${attemptLabel}`
        : `${RECONNECTING} · ${attemptLabel}`;

  // Announce the state and each attempt change — never the per-second countdown.
  // A plain reconnect has no ticking text, so its status line is announced too.
  const announcement = inLoop
    ? [
        waitingForDevice ? `${heading}. ${status}` : `${heading} ${attemptLabel}.`,
        // The device wait's status line already says why (#7454).
        waitingForDevice ? null : reasonNote,
        typedWhilePaused ? inputPausedNote : null,
      ]
        .filter(Boolean)
        .join(" ")
    : `${heading} ${status}`;

  return (
    <div
      ref={stripRef}
      className="terminal-reconnect-strip"
      // The root id is shared with the full overlay so the system-test harness
      // finds "the disconnect notice" for every variant.
      data-testid="terminal-disconnect-overlay"
      data-variant="strip"
      // A toast keep-clear zone (#5823): its Cancel / Stop stays uncovered when
      // the pane's top edge sits in the toast stack's corner.
      {...TOAST_AVOID_PROPS}
      role="region"
      aria-label={heading}
      data-cause={cause}
    >
      <LiveRegion message={announcement} data-testid="terminal-reconnect-strip-announcement" />
      {waitingForDevice ? (
        <Usb size={ICON_SIZE.xs} className="terminal-reconnect-strip__icon" aria-hidden="true" />
      ) : waiting ? (
        <WifiOff
          size={ICON_SIZE.xs}
          className="terminal-reconnect-strip__icon"
          aria-hidden="true"
        />
      ) : (
        <Spinner size={ICON_SIZE.xs} label={null} className="terminal-reconnect-strip__icon" />
      )}
      <div className="terminal-reconnect-strip__text">
        <div className="terminal-reconnect-strip__line">
          <span className="terminal-reconnect-strip__heading">{heading}</span>
          {inLoop ? (
            <span
              className="terminal-reconnect-strip__status"
              data-testid="terminal-auto-reconnect-countdown"
              title={statusTitle}
            >
              {status}
            </span>
          ) : (
            <span className="terminal-reconnect-strip__status">{status}</span>
          )}
        </div>
        {lastAttemptError && !waitingForDevice && (
          <div
            className="terminal-reconnect-strip__line terminal-reconnect-strip__reason"
            data-testid="terminal-reconnect-last-attempt-reason"
          >
            {LAST_ATTEMPT_PREFIX} {lastAttemptError}
          </div>
        )}
        {inLoop && (
          <div className="terminal-reconnect-strip__line terminal-reconnect-strip__note">
            {waitingForDevice ? (
              <span data-testid="terminal-reconnect-detail">{t("drop.deviceWait.reopens")}</span>
            ) : (
              <span data-testid="terminal-reconnect-detail" title={devicePath}>
                {reconnectDetailFor(detailTransport, devicePath && serialDeviceName(devicePath))}
              </span>
            )}{" "}
            {afterLastAttempt && (
              <>
                <span data-testid="terminal-reconnect-after-last">{afterLastAttempt}</span>{" "}
              </>
            )}
            <span
              className={
                typedWhilePaused
                  ? "terminal-reconnect-strip__input terminal-reconnect-strip__input--typed"
                  : "terminal-reconnect-strip__input"
              }
              data-testid="terminal-reconnect-input-paused"
            >
              {inputPausedNote}
            </span>
            {auto.onReconnectCommand && (
              <span data-testid="terminal-auto-reconnect-command">
                {" "}
                Will run <code>{auto.onReconnectCommand}</code> on reconnect.
              </span>
            )}
          </div>
        )}
        {shownTriggerError && (
          <div
            className="terminal-reconnect-strip__line terminal-reconnect-strip__error"
            data-testid="terminal-disconnect-trigger-error-box"
          >
            {shownTriggerError}
          </div>
        )}
      </div>
      {/* Literal testids per control, so the static testid scan (and the
          system-test harness) sees both. */}
      {waiting ? (
        <div className="terminal-reconnect-strip__actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleCancel}
            data-testid="terminal-auto-reconnect-cancel-btn"
          >
            {STOP_RECONNECTING}
          </Button>
          {canRetryNow && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleRetryNow}
              data-testid="terminal-auto-reconnect-retry-now-btn"
            >
              {t("drop.retryNow")}
            </Button>
          )}
        </div>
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
    </div>
  );
}
