/**
 * Stop the automations running in tabs that leave the window (#9028): closed
 * (a tab, a tab group, a panel) or moved to another window.
 *
 * A run whose tab goes would otherwise go on until its next send found the
 * session gone and then report a failure: the failure toast with "Run again…"
 * for a tab that no longer exists, an attention request in a background
 * window and "Failed" in History. Stopping it first, the way every Stop does,
 * gives the stopped outcome instead, with the reason in its History.
 */
import { tf } from "@/i18n/catalog";
import { quoteName } from "@/utils/joinWords";
import type { TerminalTab } from "@/types/terminal";
import type { AppState } from "./appStore";
import { stopWorkflowRunsOn } from "./slices/workflowRunRegistry";

/** Why the tabs leave: closed by the user, or moved to another window. */
export type TabDepartureKind = "closed" | "moved";

/**
 * Stop every step-by-step run and every playback of typed keys on `tabs`,
 * saying in their History why: "You closed “Bash 2”", "“Bash 2” moved to
 * another window". Runs in other tabs go on. Call it before the tabs leave.
 */
export function stopAutomationsOnTabs(
  get: () => Pick<AppState, "cancelMacroPlaybackOnTab">,
  tabs: ReadonlyArray<Pick<TerminalTab, "id" | "title">>,
  kind: TabDepartureKind
): void {
  for (const tab of tabs) {
    const reason = tf(kind === "closed" ? "automation.stoppedClosed" : "automation.stoppedMoved", {
      tab: quoteName(tab.title),
    });
    stopWorkflowRunsOn([tab.id], reason);
    // A no-op when no playback types into this tab.
    get().cancelMacroPlaybackOnTab(tab.id, reason);
  }
}
