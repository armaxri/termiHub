import { onAgentSetupProgress } from "@/services/events";
import { isSetupOutcome, useAgentSetupStatus } from "@/store/agentSetupStatus";
import { toast } from "@/components/ui";
import {
  settleBackgroundSetupToast,
  stepBackgroundSetupToast,
} from "@/components/Sidebar/agentSetupToast";
import { setupFailureToast, setupStepView } from "@/components/Sidebar/agentSetupProgress";
import { outcomeSurfaceShowing } from "@/components/Sidebar/outcomeSurface";
import type { AgentSetupFailureKind } from "@/types/generated/AgentSetupFailureKind";
import type { AgentSetupProgress } from "@/types/generated/AgentSetupProgress";
import { useTauriSubscription } from "./useTauriListener";

/**
 * The steps that report a setup's outcome after its dialog closed: a checked
 * Windows setup's (#5992), and a POSIX setup's `done` once its shell ended and
 * its path is stored (#5518). A failure the setup tab or the agent's row shows
 * on screen is not toasted: its strip says it, with Set up again (#9169). It
 * is still recorded in Recent notifications (#9498).
 */
function reportOutcome(
  agentId: string,
  step: string,
  message: string,
  agentName: string,
  failureKind: AgentSetupFailureKind | undefined
): void {
  if (step === "installed" || step === "done") {
    // toast-policy: background — checked on the host after the setup dialog closed
    toast.success(`Agent installed on ${agentName}`);
  } else if (step === "failed") {
    // Its strip shows it: no toast, but Recent notifications keeps it (#9498).
    toast.failure({
      ...setupFailureToast(agentName, failureKind, message),
      quiet: outcomeSurfaceShowing("setup", agentId),
    });
  } else if (step === "unknown") {
    // toast-policy: background — checked on the host after the setup dialog closed
    toast.info(`Agent setup on ${agentName}: outcome unknown. ${message}`);
  }
}

/**
 * Hook that folds backend `agent-setup-progress` events into the per-agent
 * setup phase (#5906), app-wide, so an agent row keeps saying "Installing…"
 * and then "Connect" even after the setup wizard was closed mid-run, and the
 * setup tab says when the run failed or was cancelled (#5865). A Windows
 * setup's outcome arrives after its wizard closed, so it is announced here
 * (#5992).
 */
export function useAgentSetupProgressEvents(): void {
  const applyProgress = useAgentSetupStatus((s) => s.applyProgress);

  useTauriSubscription(
    onAgentSetupProgress,
    (
      agentId: string,
      step: string,
      message: string,
      sessionId?: string | null,
      detail?: Partial<
        Pick<
          AgentSetupProgress,
          "failureKind" | "stepIndex" | "stepTotal" | "bytesSent" | "bytesTotal"
        >
      >
    ) => {
      // The failure kind lets the tab and the toast say it plainly (#7881).
      const failureKind = detail?.failureKind;
      applyProgress(agentId, step, message, sessionId, failureKind);
      // A setup whose dialog closed mid-run reports through its one toast (#6721).
      if (settleBackgroundSetupToast(agentId, step, message, failureKind)) return;
      // An in-flight step: the closed dialog's progress toast says it (#9497).
      if (step !== "sent" && !isSetupOutcome(step)) {
        if (stepBackgroundSetupToast(agentId, setupStepView({ ...detail, step }).heading)) return;
      }
      const tab = Object.values(useAgentSetupStatus.getState().tabs).find(
        (t) => t.agentId === agentId && t.sessionId === sessionId
      );
      if (tab) reportOutcome(agentId, step, message, tab.agentName, failureKind);
    },
    "agent_setup"
  );
}
