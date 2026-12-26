/**
 * Multi-terminal macro playback helpers (#3443; #5818 slice 5).
 *
 * A macro played on several terminals runs as independent per-target runs
 * (`playAutomationKeysOnTargets`, at most 8 at once). Each target types the
 * whole macro on its own; one that disconnects or stops accepting input ends
 * only its own run, and the others keep going. Before every chunk the target
 * is re-checked, so a tab that dropped or was taken over is never typed into.
 * These helpers bind the per-target input seam and fold the outcomes into the
 * results the one run summary reads (#8583).
 */
import type { MacroPlaybackStatus, TerminalInputInjector } from "@/services/macroPlayback";
import { withLoggedFallback } from "@/utils/loggedFallback";

import type { TargetRunResult } from "./workflowRunToasts";

import type { MacroTargetOutcome } from "./macroKeysPlayback";

/**
 * The per-target input seam of a multi-terminal playback: a chunk reaches
 * `tabId` only while `stillConnected` keeps it, and a rejected injection
 * counts as "stopped accepting input" (the target's run then ends with an
 * error). Never throws.
 */
export function createTargetInjector(
  injector: TerminalInputInjector | null,
  stillConnected: (tabId: string) => boolean
): (tabId: string, data: string) => Promise<boolean> {
  return async (tabId, data) => {
    if (!injector || !stillConnected(tabId)) return false;
    return withLoggedFallback(injector(tabId, data), false, "macro", `inject into target ${tabId}`);
  };
}

/** The counts of a finished multi-terminal playback, for its summary. */
export interface MacroTargetsTally {
  /** The playback's overall status (see {@link tallyMacroTargets}). */
  status: MacroPlaybackStatus;
  /** Targets that typed the whole macro. */
  delivered: number;
  /** Targets that stopped accepting input mid-run. */
  dropped: number;
  /** The most chunks any target typed. */
  stepsPlayed: number;
}

/**
 * Fold per-target outcomes into one playback status: `error` when no target
 * finished and none was stopped (every one dropped), `cancelled` when any was
 * stopped or never started, else `completed`. A **pure** helper.
 */
export function tallyMacroTargets(outcomes: readonly MacroTargetOutcome[]): MacroTargetsTally {
  const count = (s: MacroTargetOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  const delivered = count("completed");
  const dropped = count("error");
  const stopped = count("cancelled") + count(undefined);
  const status: MacroPlaybackStatus =
    stopped > 0 ? "cancelled" : delivered === 0 && dropped > 0 ? "error" : "completed";
  return {
    status,
    delivered,
    dropped,
    stepsPlayed: Math.max(0, ...outcomes.map((o) => o.stepsPlayed)),
  };
}

/**
 * A typed-keys run's end as the result a step-by-step run reports, for the
 * one run summary and failed-run toast (#8583): a terminal that stopped
 * accepting input failed with the `disconnected` kind, after the parts it
 * typed; one never started (`undefined`) or stopped was canceled. A **pure** helper.
 */
export function typedKeysResult(
  status: MacroPlaybackStatus | undefined,
  outcome: { stepsPlayed: number; lineLeft?: boolean },
  total: number
): TargetRunResult {
  if (status === "completed") return { status: "completed", stepsCompleted: outcome.stepsPlayed };
  if (status === "error") {
    return {
      status: "failed",
      stepsCompleted: 0,
      error: "The terminal stopped accepting input",
      failure: { kind: "disconnected", typed: outcome.stepsPlayed, total },
    };
  }
  // A stop with keys left on the line says so, as a step-by-step run's does (#6926).
  return { status: "cancelled", stepsCompleted: 0, ...(outcome.lineLeft ? { lineLeftAt: 0 } : {}) };
}
