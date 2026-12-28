import React, { useEffect, useId, useState } from "react";
import { Check, X } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { ContentOverlay } from "./ContentOverlay";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { formatElapsed } from "@/utils/formatters";
import { ICON_SIZE } from "./iconSize";
import "./ui.css";
import { busyConnectHeading, connectionStateHeading } from "@/utils/connectionStateCopy";
import { reconnectingHeading } from "@/utils/reconnectStatus";
import { clock } from "@/utils/clock";
import { t } from "@/i18n/catalog";

/** Where one connect stage stands. */
export type ConnectStageState = "pending" | "active" | "done" | "failed";

/** One step of a connect (resolve → connect → authenticate → session). */
export interface ConnectStage {
  /** Stable key (e.g. `"auth"`). */
  id: string;
  /** Short visible label (e.g. `"Authenticate"`). */
  label: string;
  /** Current state of the step. */
  state: ConnectStageState;
}

/**
 * Overall phase of the connect: two busy phases (`connecting`, `retrying`) and
 * four resting outcomes (`failed`, `timeout`, `aborted`, and `ended` for a
 * session that was up and has ended, #8478).
 */
export type ConnectProgressPhase =
  | "connecting"
  | "retrying"
  | "failed"
  | "timeout"
  | "aborted"
  | "ended";

/** Auto-retry bookkeeping shown in the `retrying` phase. */
export interface ConnectAttempt {
  /** 1-based number of the attempt in flight. */
  current: number;
  /** Retry budget, when bounded. */
  max?: number;
  /** Seconds until the next try, while backing off. */
  nextInSeconds?: number;
  /**
   * Epoch ms of the next try, while backing off: counted down on the
   * overlay's own ticking clock (#9388), in place of `nextInSeconds`.
   */
  nextAttemptAt?: number;
}

/** Props for {@link ConnectProgress}. */
export interface ConnectProgressProps {
  /** The connect phase. */
  phase: ConnectProgressPhase;
  /** What is being connected to (host, port path, agent name). */
  target: string;
  /** Connection-type label, e.g. `"Telnet"`, `"SSH"`, `"Serial port"`. */
  typeLabel: string;
  /** Connection-type glyph (a lucide icon element). */
  typeIcon: React.ReactNode;
  /** Extra facts shown as chips beside the type (port, jump host, baud rate). */
  details?: string[];
  /** Known stages, in order. Omit when the backend reports none. */
  stages?: ConnectStage[];
  /** The live status / last log line. */
  status?: string;
  /** Epoch ms when the attempt started. */
  startedAt: number;
  /** Epoch ms when the attempt times out. Omit for an unbounded wait. */
  deadlineAt?: number;
  /**
   * Fixed "now" (epoch ms) — freezes the readout for tests and screenshots.
   * Omit in the app: the readout then ticks once per second.
   */
  now?: number;
  /** Auto-retry state for the `retrying` phase. */
  attempt?: ConnectAttempt;
  /**
   * Failure body (message + hint) for the `failed` and `timeout` phases.
   * Ignored when `aborted`: an abort is the user's choice, not an error, so
   * the heading says it once and no error box repeats it (#8041).
   */
  error?: React.ReactNode;
  /** Action buttons (Abort while busy; Retry / Close tab when resting). */
  actions?: React.ReactNode;
  /** Heading override (e.g. "Restoring session"); defaults per phase. */
  heading?: string;
  /**
   * The session starts a shell rather than connecting to a host: the busy
   * heading reads "Starting {target}…" for "Connecting to {target}" (#8755).
   */
  startsShell?: boolean;
  /**
   * Time-line override (e.g. "Gave up after 1m 30s" once the deadline is
   * gone); `""` hides the line.
   */
  timeText?: string;
  /** Test hook on the time line. */
  timeTestId?: string;
  /** Extra body content after the error (hints, credential re-entry). */
  children?: React.ReactNode;
  /** Plain-text announcement for a resting phase (see {@link ContentOverlay}). */
  announcement?: string;
  /** Focus the first action when shown (pass the tab's "is active" flag). */
  autoFocusPrimaryAction?: boolean;
  /**
   * Glyph inside a resting phase's circled badge, in place of the tone's
   * glyph: an ended session draws its session-end icon (#8279, #8478).
   */
  badgeIcon?: React.ReactNode;
  /**
   * Live-region politeness override for a resting phase. By default an abort
   * is polite and every other resting phase assertive; an ended session is
   * polite when it was ended on purpose (#4514).
   */
  announce?: "polite" | "assertive";
  /**
   * Id of body content (in `children`) that describes the overlay, when it
   * shows no error box: an ended session's cause line (#7113).
   */
  describedBy?: string;
  /** Test hook on the root element. */
  "data-testid"?: string;
}

/** Ring geometry (viewBox units): radius and circumference. */
const RING_R = 28;
const RING_C = 2 * Math.PI * RING_R;

type RestingPhase = "failed" | "timeout" | "aborted" | "ended";

/**
 * The tone of a resting outcome: `failure` (red, the crossed octagon) when the
 * connect did not complete, `neutral` (grey, the stop square) when the user
 * stopped it. A timeout is a failure with a different reason: the connect gave
 * up and offers Retry, so it takes the failure's tone and glyph, and the
 * heading ("Timed out") and time line ("Gave up after …") name the reason
 * (#8260). The root carries the tone as `data-tone`, and `ui.css` keys the
 * badge, the stopped stage and the error box off it alone, so the three
 * always agree. An ended session (#8478) is calm, like an abort: its badge
 * carries the session-end glyph, toned by its cause.
 */
type RestingTone = "failure" | "neutral";

/** Resting phase → its look: one row per outcome, the single source of its tone. */
const RESTING_LOOK: Record<RestingPhase, { tone: RestingTone; heading: string }> = {
  failed: { tone: "failure", heading: connectionStateHeading("failed") },
  timeout: { tone: "failure", heading: t("connection.heading.timeout") },
  aborted: { tone: "neutral", heading: t("connection.heading.aborted") },
  ended: { tone: "neutral", heading: connectionStateHeading("ended") },
};

/** Tone → the badge glyph (the stage stepper draws the same meaning at dot size). */
const TONE_BADGE: Record<RestingTone, React.ReactNode> = {
  failure: (
    <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} size={ICON_SIZE.xl} aria-hidden />
  ),
  neutral: <MEANING_ICONS.stop size={ICON_SIZE.xl} aria-hidden />,
};

/** Wall-clock "now", ticking once per second while `active` (unless fixed). */
function useNow(active: boolean, fixed?: number): number {
  const [now, setNow] = useState(() => fixed ?? clock.now());
  useEffect(() => {
    if (fixed !== undefined || !active) return;
    setNow(clock.now());
    const id = clock.setInterval(() => setNow(clock.now()), 1000);
    return () => clock.clearInterval(id);
  }, [active, fixed]);
  return fixed ?? now;
}

/**
 * The progress ring. Its fill is a CSS animation whose negative delay equals
 * the elapsed time at render, so it advances on the compositor clock and never
 * waits on a JS timer; the comet orbit is a pure `transform` animation on an
 * HTML element, the liveness cue that keeps moving even if the main thread
 * stalls. Under reduced motion both animations stop and `--cp-progress`
 * (refreshed every second) sets the fill instead.
 */
function ProgressRing({
  icon,
  elapsedMs,
  totalMs,
  reducedMotion,
}: {
  icon: React.ReactNode;
  elapsedMs: number;
  totalMs?: number;
  reducedMotion: boolean;
}) {
  const determinate = totalMs !== undefined && totalMs > 0;
  // The animation's negative delay is fixed when the ring mounts (or the total
  // changes): re-setting it every tick would jump the running animation ahead.
  const [frozen, setFrozen] = useState({ totalMs, delay: elapsedMs });
  if (frozen.totalMs !== totalMs) setFrozen({ totalMs, delay: elapsedMs });
  const startDelay = frozen.totalMs === totalMs ? frozen.delay : elapsedMs;
  const style = determinate
    ? ({
        "--cp-duration": `${totalMs}ms`,
        "--cp-delay": `-${startDelay}ms`,
        "--cp-progress": String(Math.min(1, elapsedMs / totalMs)),
        "--cp-circumference": String(RING_C),
      } as React.CSSProperties)
    : undefined;
  const cls = [
    "ui-connect-progress__ring",
    determinate ? "" : "ui-connect-progress__ring--indeterminate",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls} style={style} aria-hidden data-testid="connect-progress-ring">
      <svg viewBox="0 0 64 64" className="ui-connect-progress__ring-svg">
        <circle className="ui-connect-progress__ring-track" cx="32" cy="32" r={RING_R} />
        {determinate && (
          <circle
            className="ui-connect-progress__ring-fill"
            cx="32"
            cy="32"
            r={RING_R}
            strokeDasharray={RING_C}
          />
        )}
      </svg>
      {!reducedMotion && (
        <span className="ui-connect-progress__comet">
          <span className="ui-connect-progress__comet-dot" />
        </span>
      )}
      <span className="ui-connect-progress__ring-icon">{icon}</span>
    </div>
  );
}

/**
 * The horizontal stage stepper. On an aborted attempt the stage it stopped at
 * draws the stop square, not a failure's cross (#8245).
 */
function StageStepper({ stages, tone }: { stages: ConnectStage[]; tone: RestingTone }) {
  return (
    <ol className="ui-connect-progress__steps" aria-label="Connection steps">
      {stages.map((s) => (
        <li
          key={s.id}
          className="ui-connect-progress__step"
          data-state={s.state}
          aria-current={s.state === "active" ? "step" : undefined}
        >
          <span className="ui-connect-progress__step-dot" aria-hidden>
            {s.state === "done" && <Check size={ICON_SIZE.xs} strokeWidth={3} />}
            {s.state === "failed" &&
              (tone === "neutral" ? (
                <MEANING_ICONS.stop size={ICON_SIZE.xs} />
              ) : (
                <X size={ICON_SIZE.xs} strokeWidth={3} />
              ))}
          </span>
          <span className="ui-connect-progress__step-label">{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** "4s elapsed · times out in 86s", or "Attempt 2 of 5 · next try in 3s". */
function timeLine(
  phase: ConnectProgressPhase,
  startedAt: number,
  deadlineAt: number | undefined,
  now: number,
  attempt?: ConnectAttempt
): string {
  const elapsedMs = Math.max(0, now - startedAt);
  const elapsed = `${formatElapsed(Math.floor(elapsedMs / 1000))} elapsed`;
  if (phase === "retrying" && attempt) {
    const of = attempt.max ? ` of ${attempt.max}` : "";
    const nextIn =
      attempt.nextAttemptAt !== undefined
        ? Math.ceil((attempt.nextAttemptAt - now) / 1000)
        : attempt.nextInSeconds;
    // Once the window is over the attempt runs: its elapsed time shows.
    const next = nextIn !== undefined && nextIn > 0 ? `next try in ${nextIn}s` : elapsed;
    return `Attempt ${attempt.current}${of} · ${next}`;
  }
  if (deadlineAt === undefined) return elapsed;
  if (phase === "timeout") {
    return `Gave up after ${formatElapsed(Math.round((deadlineAt - startedAt) / 1000))}`;
  }
  const remaining = Math.max(0, Math.ceil((deadlineAt - now) / 1000));
  return `${elapsed} · times out in ${remaining}s`;
}

/**
 * The one shared connecting surface for every connection type (#5068): a
 * progress ring that tracks the timeout, a stage stepper, the live status
 * line, and one primary action. Composes {@link ContentOverlay} for layout,
 * focus and live-region behaviour.
 */
export function ConnectProgress({
  phase,
  target,
  typeLabel,
  typeIcon,
  details = [],
  stages,
  status,
  startedAt,
  deadlineAt,
  now: fixedNow,
  attempt,
  error: errorProp,
  actions,
  heading: headingOverride,
  startsShell = false,
  timeText,
  timeTestId = "connect-progress-time",
  children,
  announcement,
  autoFocusPrimaryAction = false,
  badgeIcon,
  announce: announceOverride,
  describedBy,
  "data-testid": testId,
}: ConnectProgressProps): React.ReactElement {
  const errorId = useId();
  const busy = phase === "connecting" || phase === "retrying";
  // A failed stage during a busy phase (a retry after a failed attempt) is a failure too.
  const look = busy ? undefined : RESTING_LOOK[phase];
  const tone: RestingTone = look?.tone ?? "failure";
  // An abort is the user's own choice, and an ended session no failure:
  // neither is shown as an error (#8041, #8478).
  const error = phase === "aborted" || phase === "ended" ? undefined : errorProp;
  const reducedMotion = usePrefersReducedMotion();
  const now = useNow(busy, fixedNow);
  const elapsedMs = Math.max(0, now - startedAt);
  const totalMs = deadlineAt !== undefined ? deadlineAt - startedAt : undefined;

  const icon = busy ? (
    <ProgressRing
      // One ring per attempt (#5081): a new start time remounts it, so its
      // animation and frozen start offset begin afresh instead of inheriting
      // the previous attempt's.
      key={startedAt}
      icon={typeIcon}
      elapsedMs={elapsedMs}
      totalMs={phase === "retrying" ? undefined : totalMs}
      reducedMotion={reducedMotion}
    />
  ) : (
    <span className="ui-connect-progress__badge" aria-hidden>
      {badgeIcon ?? TONE_BADGE[tone]}
    </span>
  );
  const heading =
    headingOverride ??
    look?.heading ??
    // A retry is worded by the one reconnecting helper, as every reconnect
    // screen is (#9782): "Reconnecting to db…".
    (phase === "retrying"
      ? reconnectingHeading(target, startsShell)
      : busyConnectHeading(target, false, startsShell));

  return (
    <div
      className="ui-connect-progress"
      data-phase={phase}
      data-tone={look?.tone}
      data-testid={testId}
    >
      <ContentOverlay
        icon={icon}
        busy={busy}
        heading={heading}
        announce={
          busy ? undefined : (announceOverride ?? (phase === "aborted" ? "polite" : "assertive"))
        }
        announcement={announcement}
        describedBy={error ? errorId : describedBy}
        autoFocusPrimaryAction={autoFocusPrimaryAction}
        subheading={
          <span className="ui-connect-progress__meta">
            <span className="ui-chip">
              <span className="ui-chip__icon" aria-hidden>
                {typeIcon}
              </span>
              <span className="ui-chip__label">{typeLabel}</span>
            </span>
            {!busy && <span className="ui-chip">{target}</span>}
            {details.map((d) => (
              <span key={d} className="ui-chip">
                {d}
              </span>
            ))}
          </span>
        }
        actions={actions}
      >
        {stages && stages.length > 0 && <StageStepper stages={stages} tone={tone} />}
        {status && (
          <p className="ui-connect-progress__status">
            <span className="ui-connect-progress__status-text">{status}</span>
          </p>
        )}
        {error && (
          <div id={errorId} className="ui-connect-progress__error">
            {error}
          </div>
        )}
        {children}
        {timeText !== "" && (
          <p className="ui-connect-progress__time" data-testid={timeTestId}>
            {timeText ?? timeLine(phase, startedAt, deadlineAt, now, attempt)}
          </p>
        )}
      </ContentOverlay>
    </div>
  );
}
