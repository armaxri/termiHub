/**
 * Per-agent setup status for the agent rows (#5906).
 *
 * The setup wizard installs the agent over its own SSH session, outside the
 * agent connection, so the agent's `connectionState` and `lastError` say
 * nothing about it: right after the failed connect that offered "Set up
 * agent", the row would keep its failure look while the install runs and
 * after it succeeded. This store records what the setup is doing, from the
 * moment the user starts it (the wizard) and from the backend's
 * `agent-setup-progress` events (an app-wide listener), so the row can say
 * "Installing…" and then fall back to a plain "Connect".
 *
 * It also records the setup's own terminal tab (#5865), so the tab can say
 * when the setup is over. A failure or a cancel comes from the progress events.
 * A finished POSIX setup is reported by the exit code of the shell its script
 * replaced (`exec`). A Windows setup is never judged by an exit code: Windows
 * reports 0 for a failed one too. Its backend checks the host after the shell
 * ended and sends `installed`, `failed` or `unknown` (#5992).
 *
 * It times a running install (#6692): when it started and when it last
 * showed a sign of life (its start or a progress step), so the row and the
 * wizard can show the elapsed time and say when a setup has gone quiet.
 *
 * It keeps a failed setup (#9168): the row says "Setup failed" with the reason
 * and Set up again until the next setup starts, a connect attempt decides the
 * row again, or the agent connects.
 *
 * Session-only, like the backend's setup state: nothing is persisted, so a
 * restart forgets a failed setup too (the next connect says what is wrong).
 */

import { create } from "zustand";
import { clock } from "@/utils/clock";
import type { AgentSetupFailureKind } from "@/types/generated/AgentSetupFailureKind";

/**
 * What a setup run on an agent's host is doing, as the agent row shows it.
 * `unknown`: it ended, but its outcome could not be checked (#5992).
 * `failed`: it failed (#9168); {@link AgentSetupFailure} says why.
 */
export type AgentSetupPhase = "installing" | "installed" | "unknown" | "failed";

/** Why an agent's last setup failed (#9168): the backend's text and plain kind. */
export interface AgentSetupFailure {
  message: string;
  failureKind?: AgentSetupFailureKind;
}

/**
 * Where a setup tab's run stands, as the progress events tell it (#5865).
 * `running`: still going, or waiting for the outcome; `installed` / `failed` /
 * `unknown`: what the backend found out (`failed` also before the install, with
 * any host); `cancelled`: the user cancelled it.
 */
export type AgentSetupTabProgress =
  | { kind: "running" }
  | { kind: "installed" }
  | { kind: "failed"; message: string; failureKind?: AgentSetupFailureKind }
  | { kind: "unknown"; message: string }
  | { kind: "cancelled" };

/** One setup run's terminal tab (#5865). */
export interface AgentSetupTab {
  agentId: string;
  agentName: string;
  /** The setup's terminal session, when known: its events reach no other tab. */
  sessionId?: string;
  /**
   * The exit code of the tab's session is the setup's result (POSIX: the
   * script replaced the shell). `false` on Windows, where 0 says nothing and
   * the backend checks the host instead (#5992).
   */
  reportsExit: boolean;
  progress: AgentSetupTabProgress;
  /** The user dismissed the tab's setup strip. */
  dismissed: boolean;
}

interface AgentSetupStatusState {
  /** The setup phase per agent id; absent when no setup ran, or it was cancelled. */
  phases: Record<string, AgentSetupPhase>;
  /** Why each agent in the `failed` phase failed (#9168), by agent id. */
  failures: Record<string, AgentSetupFailure>;
  /** The setup terminal tabs, by tab id (#5865). */
  tabs: Record<string, AgentSetupTab>;
  /** When each installing agent's setup started, in ms since the epoch (#6692). */
  installingSince: Record<string, number>;
  /** When each installing agent's setup last reported a step, in ms (#6692). */
  lastActivityAt: Record<string, number>;
  /**
   * The kind of each agent's last setup failure, until its next setup starts
   * (#7881): "Set up again" after a failed download leads with the local file.
   */
  lastFailureKind: Record<string, AgentSetupFailureKind>;
  /** The user started a setup on the agent's host. */
  markInstalling: (agentId: string) => void;
  /**
   * Fold one backend `agent-setup-progress` step into the agent's phase and
   * into its running setup tab, if any. A step with a `sessionId` belongs to
   * that run: it changes nothing once another run's tab is the agent's newest.
   * `failureKind` is the backend's plain kind of an `error` step (#7881).
   */
  applyProgress: (
    agentId: string,
    step: string,
    message?: string,
    sessionId?: string | null,
    failureKind?: AgentSetupFailureKind
  ) => void;
  /**
   * The setup failed by a signal other than a progress step (#9168): a POSIX
   * script's exit code after its `done`. The row says it failed, and why.
   */
  markFailed: (agentId: string, failure: AgentSetupFailure) => void;
  /** Forget the agent's setup phase (a new connect, a failed start). */
  clear: (agentId: string) => void;
  /**
   * The user gave up on a running setup (#6692): forget its phase and mark the
   * agent's running setup tabs cancelled.
   */
  stopSetup: (agentId: string) => void;
  /** Record the terminal tab a setup run opened (#5865). */
  registerSetupTab: (
    tabId: string,
    tab: { agentId: string; agentName: string; sessionId?: string; reportsExit: boolean }
  ) => void;
  /** Hide the setup strip of a tab (the user dismissed it). */
  dismissSetupTab: (tabId: string) => void;
}

/**
 * The progress steps that end a setup run with an outcome (#8520): it
 * installed (`done` on POSIX, `installed` from a checked host), failed
 * (`error`, `failed`), was cancelled, could not be checked (`unknown`), or its
 * POSIX shell ended without installing (`ended`, #5518). Every other step is
 * in flight; `sent` only hands the run to its setup tab.
 */
const SETUP_OUTCOME_STEPS: ReadonlySet<string> = new Set([
  "done",
  "installed",
  "error",
  "failed",
  "cancelled",
  "unknown",
  "ended",
]);

/**
 * Whether a progress `step` is a setup's outcome (#8520): the one place the
 * dialog, the background toast and the agent row decide that a run is over.
 */
export function isSetupOutcome(step: string): boolean {
  return SETUP_OUTCOME_STEPS.has(step);
}

/** The phase a setup progress `step` leaves the agent in (`null`: none). */
export function setupPhaseAfterStep(step: string): AgentSetupPhase | null {
  if (!isSetupOutcome(step)) return "installing";
  if (step === "done" || step === "installed") return "installed";
  if (step === "unknown") return "unknown";
  // The row keeps a failure until the user acts (#9168).
  if (isFailureStep(step)) return "failed";
  // A cancel, or a POSIX setup that did not install; its tab says why.
  return null;
}

function withPhase(
  phases: Record<string, AgentSetupPhase>,
  agentId: string,
  phase: AgentSetupPhase | null
): Record<string, AgentSetupPhase> {
  if (phase === null) {
    if (!(agentId in phases)) return phases;
    const next = { ...phases };
    delete next[agentId];
    return next;
  }
  return phases[agentId] === phase ? phases : { ...phases, [agentId]: phase };
}

/** The install timing records of every agent (#6692). */
interface SetupTiming {
  installingSince: Record<string, number>;
  lastActivityAt: Record<string, number>;
}

function without(record: Record<string, number>, agentId: string): Record<string, number> {
  if (!(agentId in record)) return record;
  const next = { ...record };
  delete next[agentId];
  return next;
}

/**
 * Times an install (#6692): a setup that enters `installing` starts its clock,
 * every step while it runs counts as activity, and any other phase drops both.
 */
function withTiming(
  s: SetupTiming & { phases: Record<string, AgentSetupPhase> },
  agentId: string,
  phase: AgentSetupPhase | null,
  now: number
): SetupTiming {
  if (phase !== "installing") {
    return {
      installingSince: without(s.installingSince, agentId),
      lastActivityAt: without(s.lastActivityAt, agentId),
    };
  }
  const running = s.phases[agentId] === "installing" && agentId in s.installingSince;
  return {
    installingSince: running ? s.installingSince : { ...s.installingSince, [agentId]: now },
    lastActivityAt: { ...s.lastActivityAt, [agentId]: now },
  };
}

/**
 * The progress a setup tab is left in after `step` (#5865). Only a running tab
 * moves: once it failed, was cancelled or has its outcome, a late or repeated
 * event (the dialog and the app-wide listener both fold each one)
 * changes nothing.
 */
export function setupTabProgressAfterStep(
  tab: AgentSetupTab,
  step: string,
  message = "",
  failureKind?: AgentSetupFailureKind
): AgentSetupTabProgress {
  if (tab.progress.kind !== "running") return tab.progress;
  if (isFailureStep(step)) {
    return failureKind ? { kind: "failed", message, failureKind } : { kind: "failed", message };
  }
  if (step === "cancelled") return { kind: "cancelled" };
  if (step === "installed") return { kind: "installed" };
  if (step === "unknown") return { kind: "unknown", message };
  // "done" (POSIX) and "sent" (Windows) only mean the install was started.
  return tab.progress;
}

/** Whether a progress `step` reports a failed setup. */
function isFailureStep(step: string): boolean {
  return step === "error" || step === "failed";
}

/**
 * The agents' last failure kinds after `step` (#7881): a failure records its
 * kind (or forgets an earlier one when it has none); other steps keep them.
 */
function withFailureKind(
  kinds: Record<string, AgentSetupFailureKind>,
  agentId: string,
  step: string,
  failureKind: AgentSetupFailureKind | undefined
): Record<string, AgentSetupFailureKind> {
  if (!isFailureStep(step)) return kinds;
  if (failureKind) {
    return kinds[agentId] === failureKind ? kinds : { ...kinds, [agentId]: failureKind };
  }
  return forgetFailureKind(kinds, agentId);
}

function forgetFailureKind(
  kinds: Record<string, AgentSetupFailureKind>,
  agentId: string
): Record<string, AgentSetupFailureKind> {
  if (!(agentId in kinds)) return kinds;
  const next = { ...kinds };
  delete next[agentId];
  return next;
}

/**
 * The agents' failure records once `agentId` enters `phase` (#9168): a failure
 * records why, any other phase forgets it.
 */
function withFailure(
  failures: Record<string, AgentSetupFailure>,
  agentId: string,
  phase: AgentSetupPhase | null,
  message: string | undefined,
  failureKind: AgentSetupFailureKind | undefined
): Record<string, AgentSetupFailure> {
  if (phase === "failed") {
    const failure: AgentSetupFailure = failureKind
      ? { message: message ?? "", failureKind }
      : { message: message ?? "" };
    return { ...failures, [agentId]: failure };
  }
  if (!(agentId in failures)) return failures;
  const next = { ...failures };
  delete next[agentId];
  return next;
}

function withTabProgress(
  tabs: Record<string, AgentSetupTab>,
  agentId: string,
  step: string,
  message: string | undefined,
  sessionId: string | null | undefined,
  failureKind?: AgentSetupFailureKind
): Record<string, AgentSetupTab> {
  let next = tabs;
  for (const [tabId, tab] of Object.entries(tabs)) {
    if (tab.agentId !== agentId || isOtherRun(tab, sessionId)) continue;
    const progress = setupTabProgressAfterStep(tab, step, message, failureKind);
    if (progress === tab.progress) continue;
    if (next === tabs) next = { ...tabs };
    next[tabId] = { ...tab, progress };
  }
  return next;
}

/** Whether a step of `sessionId`'s run is not about `tab`'s run. */
function isOtherRun(tab: AgentSetupTab, sessionId: string | null | undefined): boolean {
  return !!sessionId && !!tab.sessionId && tab.sessionId !== sessionId;
}

/** Whether the agent's newest setup tab belongs to another run than `sessionId`'s. */
function isSuperseded(
  tabs: Record<string, AgentSetupTab>,
  agentId: string,
  sessionId: string | null | undefined
): boolean {
  const newest = Object.values(tabs)
    .filter((tab) => tab.agentId === agentId)
    .pop();
  return !!newest && isOtherRun(newest, sessionId);
}

export const useAgentSetupStatus = create<AgentSetupStatusState>((set) => ({
  phases: {},
  failures: {},
  tabs: {},
  installingSince: {},
  lastActivityAt: {},
  lastFailureKind: {},
  markInstalling: (agentId) =>
    set((s) => ({
      ...withTiming(s, agentId, "installing", clock.now()),
      phases: withPhase(s.phases, agentId, "installing"),
      failures: withFailure(s.failures, agentId, "installing", undefined, undefined),
      lastFailureKind: forgetFailureKind(s.lastFailureKind, agentId),
    })),
  applyProgress: (agentId, step, message, sessionId, failureKind) =>
    set((s) => {
      const tabs = withTabProgress(s.tabs, agentId, step, message, sessionId, failureKind);
      if (isSuperseded(s.tabs, agentId, sessionId)) return { tabs };
      const phase = setupPhaseAfterStep(step);
      return {
        ...withTiming(s, agentId, phase, clock.now()),
        phases: withPhase(s.phases, agentId, phase),
        failures: withFailure(s.failures, agentId, phase, message, failureKind),
        lastFailureKind: withFailureKind(s.lastFailureKind, agentId, step, failureKind),
        tabs,
      };
    }),
  markFailed: (agentId, failure) =>
    set((s) => ({
      ...withTiming(s, agentId, "failed", clock.now()),
      phases: withPhase(s.phases, agentId, "failed"),
      failures: withFailure(s.failures, agentId, "failed", failure.message, failure.failureKind),
    })),
  clear: (agentId) =>
    set((s) => ({
      ...withTiming(s, agentId, null, clock.now()),
      phases: withPhase(s.phases, agentId, null),
      failures: withFailure(s.failures, agentId, null, undefined, undefined),
    })),
  stopSetup: (agentId) =>
    set((s) => ({
      ...withTiming(s, agentId, null, clock.now()),
      phases: withPhase(s.phases, agentId, null),
      failures: withFailure(s.failures, agentId, null, undefined, undefined),
      tabs: withTabProgress(s.tabs, agentId, "cancelled", undefined, undefined),
    })),
  registerSetupTab: (tabId, tab) =>
    set((s) => ({
      tabs: { ...s.tabs, [tabId]: { ...tab, progress: { kind: "running" }, dismissed: false } },
    })),
  dismissSetupTab: (tabId) =>
    set((s) => {
      const tab = s.tabs[tabId];
      if (!tab || tab.dismissed) return s;
      return { tabs: { ...s.tabs, [tabId]: { ...tab, dismissed: true } } };
    }),
}));
