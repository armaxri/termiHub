/**
 * Restore / launch helpers (#2881): the restore-in-progress
 * guard (#1146), the restore prompt's reachability probe (#1931), session
 * teardown before a restore, the restore cohort and its summary toast. Moved
 * verbatim out of `appStore.ts` (which re-exports them) so slices import them
 * without pulling in the root store.
 */

import type { TabGroup } from "@/types/terminal";
import {
  closeTerminal as apiCloseTerminal,
  detachPersistentTab as apiDetachPersistentTab,
  listSerialPorts,
  releaseSession,
} from "@/services/api";
import { type RestorePrompt } from "@/utils/restoreMode";
import { probeRestoreTargets } from "@/utils/restoreReachability";
import { probeTargetReachable } from "@/services/networkApi";
import { fireAndForget, frontendLog, frontendWarn } from "@/utils/frontendLog";
import { onRestoreCohortSettled, type RestoreCohortKind } from "./restoreCohortBridge";
import { tf } from "@/i18n/catalog";
import { toast } from "@/components/ui";
import { getAllLeaves } from "@/utils/panelTree";
import type { AppState } from "./appStore";
import { collectWindowTabs, type LayoutViewState } from "./layoutHelpers";
import { bestEffortOwnership } from "./windowHelpers";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";
import { failureReason } from "@/components/ui/Toast/failureReason";
import { countOf, joinWordsCapped, LISTED_WORDS, quoteName } from "@/utils/joinWords";

export const LAST_SESSION_SAVE_DEBOUNCE_MS = 500;
/**
 * Safety timeout for the restore-in-progress guard (#1146; #4387).
 * After a restore/launch places its layout, per-tab connects keep mutating the
 * tree until every tab has connected or failed; we hold
 * {@link AppState.restoreInProgress} until then so those transient
 * (still-connecting / agent-error) states are not auto-saved over the good
 * session. The guard lowers on the real signal — the restore cohort settling
 * ({@link onRestoreCohortSettled}) — and this generous timeout only exists so a
 * lost settlement (bridge/transport failure, a tab that never reports) cannot
 * disable auto-save for the rest of the session.
 */
export const RESTORE_GUARD_SAFETY_TIMEOUT_MS = 30_000;
let restoreSafetyTimer: ReturnType<typeof setTimeout> | null = null;
/** The setter of the currently raised guard; `null` while the guard is down. */
let raisedGuardSetState: ((partial: Partial<AppState>) => void) | null = null;
let settledSubscription: (() => void) | null = null;

function lowerRestoreGuard(reason: "settled" | "timeout"): void {
  const setState = raisedGuardSetState;
  if (!setState) return;
  raisedGuardSetState = null;
  if (restoreSafetyTimer) {
    clock.clearTimeout(restoreSafetyTimer);
    restoreSafetyTimer = null;
  }
  setState({ restoreInProgress: false });
  if (reason === "settled") {
    frontendLog("workspace", "restore cohort settled; auto-save re-enabled");
  } else {
    frontendWarn(
      "workspace",
      `restore cohort did not report settled within ${RESTORE_GUARD_SAFETY_TIMEOUT_MS}ms; ` +
        "auto-save re-enabled by safety timeout"
    );
  }
}

/**
 * Raise the restore-in-progress guard (#1146). Call immediately before a
 * restore/launch places its layout (and before it begins its restore cohort) so
 * the auto-save subscription and any in-flight per-tab connects are skipped until
 * the cohort settles. The guard lowers when the most recently begun cohort
 * settles (#4387), or after {@link RESTORE_GUARD_SAFETY_TIMEOUT_MS} at the
 * latest. Safe to call repeatedly — overlapping restores re-arm the timeout and
 * wait for the newest cohort.
 */
export function beginRestoreGuard(setState: (partial: Partial<AppState>) => void): void {
  if (!settledSubscription) {
    settledSubscription = onRestoreCohortSettled(() => lowerRestoreGuard("settled"));
  }
  raisedGuardSetState = setState;
  setState({ restoreInProgress: true });
  if (restoreSafetyTimer) clock.clearTimeout(restoreSafetyTimer);
  restoreSafetyTimer = clock.setTimeout(() => {
    restoreSafetyTimer = null;
    lowerRestoreGuard("timeout");
  }, RESTORE_GUARD_SAFETY_TIMEOUT_MS);
}

/**
 * Probe reachability for a pending restore prompt and patch its tabs with the
 * results (#1931). Runs in the background after the dialog opens so the prompt
 * shows immediately; when the probe resolves, the prompt is updated in place so
 * the dialog can flag unreachable targets. Stale results (the prompt changed or
 * was dismissed meanwhile) are dropped by identity check.
 */
export async function probeRestorePromptReachability(
  prompt: RestorePrompt,
  getState: () => AppState,
  setState: (partial: Partial<AppState>) => void
): Promise<void> {
  const targets = prompt.tabs.map((t) => t.target ?? { kind: "local" as const });
  try {
    const results = await probeRestoreTargets(targets, {
      listSerialPorts,
      probeHost: (host, port) => probeTargetReachable(host, port),
    });
    // Only apply if this exact prompt is still the active one.
    if (getState().restorePrompt !== prompt) return;
    setState({
      restorePrompt: {
        ...prompt,
        tabs: prompt.tabs.map((tab, i) =>
          // The summary already marked it (its saved connection was deleted,
          // #8957): no probe result can make that tab openable.
          tab.reachability === "unreachable"
            ? tab
            : {
                ...tab,
                reachability: results[i]?.reachability ?? "unknown",
                unreachableReason: results[i]?.reason,
              }
        ),
      },
    });
  } catch (err) {
    // A probe failure leaves reachability unknown — never blocks restore.
    frontendLog("workspace", `restore reachability probe failed: ${errorMessage(err)}`);
  }
}

/**
 * Tear down every live backend session currently held by the store
 * (#1146). `launchWorkspace` / `restoreLastSession` replace the whole layout with
 * a single `set(...)`; without this, the prior tabs' PTY/SSH/agent sessions are
 * dropped from the store and orphaned into the Open Connections panel with no
 * tab to reach them. Call this BEFORE placing the new groups.
 *
 * The active group's live tree lives in `rootPanel`; every other group's tree
 * lives in `group.rootPanel` (mirrors {@link captureAllTabGroups}). Persistent
 * sessions are detached rather than killed so their background process survives
 * and can be re-adopted — the same distinction the Terminal unmount cleanup
 * makes. Failures are swallowed: a best-effort close must never block the
 * launch/restore that follows.
 */
export function teardownAllSessions(state: LayoutViewState): void {
  const tabs = collectWindowTabs(state);
  let closed = 0;
  for (const tab of tabs) {
    if (!tab.sessionId) continue;
    const sessionId = tab.sessionId;
    closed++;
    if (tab.persistentConnectionId) {
      // Persistent session — detach so the background process keeps running.
      // A failed detach may leak the backend session, so surface it at ERROR
      // (bulk teardown — LogViewer visibility, no per-item toast).
      fireAndForget(
        apiDetachPersistentTab(sessionId, tab.id),
        `detach persistent session ${sessionId} during workspace teardown`,
        "error"
      );
    } else {
      fireAndForget(
        apiCloseTerminal(sessionId),
        `close session ${sessionId} during workspace teardown`,
        "error"
      );
    }
    // This window stops rendering the session, so relinquish its ownership
    // (#1939) — the window is not being destroyed here (a restore/launch is
    // replacing its tabs in place), so the backend's window-destroy
    // `release_all_for_window` will not fire.
    bestEffortOwnership(() => releaseSession(sessionId));
  }
  if (closed > 0) {
    frontendLog("workspace", `tore down ${closed} live session(s) before restore/launch`);
  }
}

/**
 * Partition the tabs of freshly-built restore/launch groups into the cohort that
 * feeds the aggregate partial-restore summary (#1146). Only `terminal`
 * tabs will attempt a live connect (settling via {@link setTabSessionId} /
 * {@link setTerminalDisconnectWithError}); `agent-error` tabs are resolved as
 * failed at build time and never emit a settle signal, so they are pre-counted
 * as failed. All other content types (editors, settings, …) are not connections
 * and are ignored.
 */
export function collectRestoreCohort(groups: TabGroup[]): {
  pendingTabIds: string[];
  preFailedCount: number;
} {
  const tabs = groups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((leaf) => leaf.tabs));
  // A tab held for confirming an imported inline config (#4434) does not
  // connect until the user confirms it, so it is not waited on.
  const pendingTabIds = tabs
    .filter((t) => t.contentType === "terminal" && !t.pendingImportedConnection)
    .map((t) => t.id);
  const preFailedCount = tabs.filter((t) => t.contentType === "agent-error").length;
  return { pendingTabIds, preFailedCount };
}

/** A tab a restore/launch could not reconnect, as its summary names it (#8555). */
export interface FailedRestoreTab {
  /** The tab's title. */
  title: string;
  /** Why it did not connect, when known. */
  reason?: string;
}

/** What the partial-restore summary can offer besides its message (#8555). */
export interface RestoreSummaryRecovery {
  /** The live terminal tabs still available to retry. */
  retryTabIds: readonly string[];
  /** Re-drive {@link retryTabIds}: the "Reconnect failed tabs" action. */
  onReconnect: () => void;
  /** The failed tabs it can name, in tab order. */
  failedTabs?: readonly FailedRestoreTab[];
  /** Bring the first failed tab to the front: the link "Show tab", when nothing can be retried. */
  onShow?: () => void;
}

/**
 * The names line of a partial-restore summary: `“A”, “B” and 2 more`. Tabs the
 * summary cannot name (`failed` counts more than `named`) count as other tabs.
 */
export function failedTabsLine(named: readonly FailedRestoreTab[], failed: number): string {
  const words = named.map((tab) => quoteName(tab.title));
  const unnamed = failed - named.length;
  if (unnamed > 0) words.push(countOf(unnamed, named.length > 0 ? "other tab" : "tab"));
  return joinWordsCapped(words);
}

/** A settled cohort's tallies and what placed its tabs (#9799). */
export interface RestoreSummary {
  total: number;
  restored: number;
  failed: number;
  /** The pending toast to resolve in place, if any. */
  toastId?: string | number;
  /** What placed the tabs; a startup restore when absent. */
  kind?: RestoreCohortKind;
  /** The workspace a launch opened. */
  name?: string;
}

/** The catalog key stem for a summary's words: `.one` / `.other` / `.partial`. */
type SummaryWording =
  | "restore.summary.restored"
  | "restore.summary.opened"
  | "restore.summary.openedUnnamed"
  | "restore.summary.reconnected";

/** Word a summary for what placed the tabs; a launch names its workspace. */
function summaryWording(kind: RestoreCohortKind, name: string | undefined): SummaryWording {
  if (kind === "reconnect") return "restore.summary.reconnected";
  if (kind === "launch") return name ? "restore.summary.opened" : "restore.summary.openedUnnamed";
  return "restore.summary.restored";
}

/**
 * The aggregate restore/launch summary toast — the render surface of the
 * restore-cohort machine (#1146 / #1227). Extracted so the local reducer path and
 * the projection-driven render cut ({@link restoreCohortBridge}) fire byte-identical
 * feedback: a success toast when every tab connected, otherwise a warning that
 * stays until dismissed (#8555) — it is raised while the window is still coming
 * up, like the lost-text notice (#8359), so a toast that went away on its own
 * would be missed. The warning names the failed tabs (all of them, with each
 * reason, behind Details) and offers the one-tap bulk "Reconnect failed tabs"
 * when a failed tab can be retried, otherwise links "Show tab" for the first one.
 */
export function raiseRestoreSummary(
  summary: RestoreSummary,
  recovery: RestoreSummaryRecovery
): void {
  const { total, restored, failed, toastId } = summary;
  const wording = summaryWording(summary.kind ?? "restore", summary.name);
  const name = summary.name ? quoteName(summary.name) : "";
  if (failed === 0) {
    // Resolve the pending bulk-retry toast in place when present.
    // toast-policy: background — a restore, launch or bulk retry finished connecting
    toast.success(tf(total === 1 ? `${wording}.one` : `${wording}.other`, { count: total, name }), {
      id: toastId,
    });
    return;
  }
  const failedTabs = recovery.failedTabs ?? [];
  const retry = recovery.retryTabIds.length > 0;
  const action = retry
    ? {
        label: "Reconnect failed tabs",
        onClick: recovery.onReconnect,
        testId: "restore-summary-reconnect",
      }
    : undefined;
  // Show tab leads somewhere, so it is the link, not the action (#9226).
  const link =
    !retry && recovery.onShow && failedTabs.length > 0
      ? { label: "Show tab", onClick: recovery.onShow, testId: "restore-summary-show" }
      : undefined;
  // Details list every failed tab when the line above had to cut the names or
  // a reason is known; otherwise they would only repeat it.
  // Each reason reads like a failure toast's description: its human message,
  // first line only.
  const lines = failedTabs.map((tab) => {
    const reason = failureReason(tab.reason).description;
    return { line: reason ? `${quoteName(tab.title)}: ${reason}` : quoteName(tab.title), reason };
  });
  const details =
    failedTabs.length > LISTED_WORDS || lines.some((l) => l.reason)
      ? lines.map((l) => l.line)
      : undefined;
  toast.warning(tf(`${wording}.partial`, { restored, total, failed, name }), {
    id: toastId,
    description: failedTabsLine(failedTabs, failed),
    details,
    action,
    link,
    testId: "restore-partial-summary",
  });
}
