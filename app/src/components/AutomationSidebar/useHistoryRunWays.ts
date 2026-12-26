import { useAutomationEditor } from "@/components/AutomationEditor";
import {
  runSessionMenuActionWith,
  sessionMenuActionFor,
  type SessionMenuAction,
} from "@/components/Terminal/terminalTabMenuItems";
import { useTerminalTabStatusMaps } from "@/components/Terminal/useTerminalTabStatusMaps";
import { openRunPicker } from "@/services/contextCommands";
import { collectLiveTabs, getActiveTab, useAppStore } from "@/store/appStore";
import type { FailedRunWay, FailedStep } from "@/store/slices/automationRunActions";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { deriveTabStatus } from "@/utils/tabStatus";
import { showTerminal } from "@/utils/showTerminal";
import { failedStepOf, historyRunWays } from "./historyFormat";
import { failedRunLinkDropped } from "./runFailureText";

/** What a History run offers, shared by its details and its row menu (#9303). */
export interface HistoryRunWays {
  /** Its automation, while it exists: Edit and Run again… need it. */
  automation: Automation | undefined;
  /** A failed run's step, which Edit opens the editor on (#8295). */
  failedStep: FailedStep | undefined;
  /** Edit and Run again…, the one to lead with first ({@link historyRunWays}). */
  ways: readonly [FailedRunWay, FailedRunWay];
  /** The first way leads: a failed run's toast offers it as its action. */
  leads: boolean;
  /** Open its automation's editor, at the failed step when there is one. */
  edit: () => void;
  /** Open the run picker on its automation, on its own terminal while that is open. */
  again: () => void;
  /** Its terminal is open here and not the one in front already: Show terminal. */
  canShowTerminal: boolean;
  /**
   * It failed because its terminal's link dropped and that terminal is still
   * open: "What to do" says to connect it again, so it offers the terminal's
   * own Reconnect ({@link useRunTerminalSessionAction}).
   */
  canReconnect: boolean;
}

/**
 * The ways on from a History run (#9303), in the order its toast offers them:
 * a failed run that running again can fix leads with **Run again…**, which
 * opens on the terminal it ran in, not the last choice.
 */
export function useHistoryRunWays(run: AutomationRun): HistoryRunWays {
  const automation = useAppStore((s) => s.automations.find((a) => a.id === run.automationId));
  const openEditor = useAutomationEditor((s) => s.open);
  const tabOpen = useAppStore(
    (s) => run.tabId !== undefined && collectLiveTabs(s).some((x) => x.id === run.tabId)
  );
  const inFront = useAppStore((s) => run.tabId !== undefined && getActiveTab(s)?.id === run.tabId);
  const failedStep = failedStepOf(run, automation);
  return {
    automation,
    failedStep,
    ways: historyRunWays(run),
    leads: run.status === "failed",
    edit: () => {
      if (automation) openEditor(automation, false, failedStep ? { step: failedStep } : undefined);
    },
    again: () => {
      if (automation) {
        openRunPicker(automation.id, undefined, tabOpen && run.tabId ? [run.tabId] : undefined);
      }
    },
    canShowTerminal: tabOpen && !inFront,
    canReconnect: tabOpen && run.status === "failed" && failedRunLinkDropped(run),
  };
}

/**
 * The action that gets a terminal's session back, the one its session-end
 * strip and tab menu offer (Reconnect, Restart, Start new shell), or `null`
 * while it is live or connecting. Mount it only where it is offered: it
 * subscribes to the session-lifecycle maps.
 */
export function useRunTerminalSessionAction(tabId: string): SessionMenuAction | null {
  const { maps } = useTerminalTabStatusMaps();
  const tab = useAppStore((s) => collectLiveTabs(s).find((x) => x.id === tabId));
  if (!tab) return null;
  return sessionMenuActionFor(
    tab,
    deriveTabStatus(maps, tabId),
    !!maps.terminalSessionLost?.[tabId]
  );
}

/** Bring the terminal to the front and run its session action, as the refused-run toast does. */
export function runTerminalSessionAction(tabId: string, action: SessionMenuAction): void {
  showTerminal(tabId);
  runSessionMenuActionWith(useAppStore.getState(), tabId, action);
}
