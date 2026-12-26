/**
 * The one toast a running agent setup reports through, once its dialog has
 * closed (#6721). While the setup dialog is open, its own progress block is
 * the only surface: no toast repeats it. When the dialog closes with the setup
 * still running, a loading toast takes over and resolves in place as the
 * app-wide progress listener sees the setup end.
 */
import { toast } from "@/components/ui";
import { isSetupOutcome } from "@/store/agentSetupStatus";
import type { AgentSetupFailureKind } from "@/types/generated/AgentSetupFailureKind";
import { setupFailureToast } from "./agentSetupProgress";
import { quoteName } from "@/utils/joinWords";
import { outcomeSurfaceShowing } from "./outcomeSurface";

/** The toast id of an agent's setup, so every report about it replaces the last. */
export function agentSetupToastId(agentId: string): string {
  return `agent-setup-${agentId}`;
}

/** Agents whose setup reports through a loading toast, by id, with their name. */
const pending = new Map<string, string>();

/**
 * The setup dialog closed while its setup runs on: a loading toast now says
 * so, until the setup ends.
 */
export function showBackgroundSetupToast(agentId: string, agentName: string): void {
  pending.set(agentId, agentName);
  toast.loading(`Setting up the agent on ${agentName}…`, { id: agentSetupToastId(agentId) });
}

/**
 * Resolve an agent's background setup toast from a progress step. Returns
 * true when the step was reported here, so the caller adds no second toast.
 * In-flight steps keep the loading toast; `sent` hands the setup to its tab;
 * every outcome (`isSetupOutcome`) resolves it, so none leaves it spinning
 * (#8520). A failure with a known `failureKind` is said in the dialog's plain words,
 * with the raw `message` behind Details (#7881). A failure whose setup tab
 * or row already says so on screen only takes the loading toast down: the
 * strip is where the user looks, and a toast would say it twice (#9169).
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
      if (outcomeSurfaceShowing("setup", agentId)) {
        toast.dismiss(id);
        return true;
      }
      toast.failure({ ...setupFailureToast(agentName, failureKind, message), id });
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
