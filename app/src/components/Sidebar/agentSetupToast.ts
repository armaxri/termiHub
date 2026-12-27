/**
 * The one toast a running agent setup reports through, once its dialog has
 * closed (#6721). While the setup dialog is open, its own progress block is
 * the only surface: no toast repeats it. When the dialog closes with the setup
 * still running, the shared progress toast takes over (#9497): it says the
 * current step, offers Cancel and Hide, and resolves in place as the app-wide
 * progress listener sees the setup end.
 */
import { toast } from "@/components/ui";
import { cancelAgentSetup } from "@/services/api";
import { isSetupOutcome } from "@/store/agentSetupStatus";
import type { AgentSetupFailureKind } from "@/types/generated/AgentSetupFailureKind";
import { setupFailureToast } from "./agentSetupProgress";
import { quoteName } from "@/utils/joinWords";
import { outcomeSurfaceShowing } from "./outcomeSurface";

/** The toast id of an agent's setup, so every report about it replaces the last. */
export function agentSetupToastId(agentId: string): string {
  return `agent-setup-${agentId}`;
}

/** Agents whose setup reports through a progress toast, by id, with their name. */
const pending = new Map<string, string>();

/** Show (or update) an agent's background setup progress, `step` under the title. */
function showSetupProgress(agentId: string, agentName: string, step?: string): void {
  const id = agentSetupToastId(agentId);
  toast.progress({
    id,
    title: `Setting up the agent on ${agentName}…`,
    description: step,
    // The backend aborts the upload or install and rolls back; its `cancelled`
    // step then resolves this toast into "was canceled".
    onStop: () => {
      toast.progress({ id, title: `Canceling the agent setup on ${agentName}…` });
      cancelAgentSetup(agentId).catch((err: unknown) => {
        pending.delete(agentId);
        toast.failure({ title: "Couldn't cancel the agent setup", reason: err, id });
      });
    },
    stopLabel: "Cancel",
    stopTestId: "agent-setup-toast-cancel",
    hideTestId: "agent-setup-toast-hide",
  });
}

/**
 * The setup dialog closed while its setup runs on: a progress toast now says
 * so, with the step it is on, until the setup ends.
 */
export function showBackgroundSetupToast(agentId: string, agentName: string, step?: string): void {
  pending.set(agentId, agentName);
  showSetupProgress(agentId, agentName, step);
}

/**
 * An in-flight step of a setup whose dialog closed: its progress toast says
 * the step now (`heading`, "Step 3 of 5 · Uploading the agent"). Returns true
 * when the setup reports through a toast here.
 */
export function stepBackgroundSetupToast(agentId: string, heading: string): boolean {
  const agentName = pending.get(agentId);
  if (agentName === undefined) return false;
  showSetupProgress(agentId, agentName, heading);
  return true;
}

/**
 * Resolve an agent's background setup toast from a progress step. Returns
 * true when the step was reported here, so the caller adds no second toast.
 * In-flight steps keep the loading toast; `sent` hands the setup to its tab;
 * every outcome (`isSetupOutcome`) resolves it, so none leaves it spinning
 * (#8520). A failure with a known `failureKind` is said in the dialog's plain words,
 * with the raw `message` behind Details (#7881). A failure whose setup tab
 * or row already says so on screen takes the loading toast down and is
 * only recorded in Recent notifications: the strip is where the user looks,
 * and a toast would say it twice (#9169, #9498).
 */
export function settleBackgroundSetupToast(
  agentId: string,
  step: string,
  message: string,
  failureKind?: AgentSetupFailureKind
): boolean {
  const agentName = pending.get(agentId);
  if (agentName === undefined) return false;
  if (step !== "sent" && !isSetupOutcome(step)) return false;
  const id = agentSetupToastId(agentId);
  pending.delete(agentId);
  switch (step) {
    case "done":
    case "installed":
      // toast-policy: background — the setup ran on after its dialog closed
      toast.success(`Agent installed on ${agentName}`, { id });
      return true;
    case "error":
    case "failed":
      // Its strip shows it: no toast, but Recent notifications keeps it (#9498).
      toast.failure({
        ...setupFailureToast(agentName, failureKind, message),
        id,
        quiet: outcomeSurfaceShowing("setup", agentId),
      });
      return true;
    case "cancelled":
      // An outcome title (docs/copy-style.md): the setup stopped, it did not fail.
      toast.failure({
        title: `Agent setup on ${quoteName(agentName)} was canceled`,
        reason: message,
        id,
      });
      return true;
    case "unknown":
      // toast-policy: background — checked on the host after the setup dialog closed
      toast.info(`Agent setup on ${agentName}: outcome unknown. ${message}`, { id });
      return true;
    case "sent":
      // The commands run in the setup tab now; its outcome is reported as
      // usual, so the loading toast must not wait for it.
      // toast-policy: background — the setup ran on after its dialog closed
      toast.info(`Agent setup on ${agentName} continues in its setup tab`, { id });
      return true;
    default:
      // "ended": the shell ended without installing; its setup tab says why,
      // so the loading toast just goes.
      toast.dismiss(id);
      return true;
  }
}

/** Forget an agent's background toast without resolving it (tests, a new run). */
export function forgetBackgroundSetupToast(agentId: string): void {
  pending.delete(agentId);
}
