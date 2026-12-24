import type { LocalAgentBinaryCheck } from "@/types/generated/LocalAgentBinaryCheck";

/** What the setup form holds, as far as starting it is concerned. */
export interface AgentSetupSubmitState {
  binarySource: "github" | "branch" | "local";
  /** A build is chosen in the architecture list. */
  archSelected: boolean;
  branchName: string;
  branchBuildsAllowed: boolean;
  localBinaryPath: string;
  /** The backend's verdict on the local file; `null` until it is known. */
  localCheck: LocalAgentBinaryCheck | null;
  allowUnverified: boolean;
  /** A download of a build for another processor is picked. */
  mismatchedBuild: boolean;
  allowMismatch: boolean;
}

/**
 * Why the setup cannot be started yet, in the words the dialog's footer says
 * beside its disabled primary button (#8519), or `null` when it can be. The
 * first blocker in the form's order wins, so the reason points at the next
 * thing to do.
 */
export function agentSetupSubmitBlocker(s: AgentSetupSubmitState): string | null {
  if (s.binarySource === "local") {
    if (!s.localBinaryPath) return "Choose the agent binary to install.";
    if (s.localCheck?.status === "rejected") return "termiHub will not install this file.";
    if (s.localCheck?.status !== "verified" && !s.allowUnverified) {
      return "Confirm the unverified binary above.";
    }
    return null;
  }
  if (!s.archSelected) return "Select a build for the host.";
  if (s.binarySource === "branch" && (!s.branchBuildsAllowed || !s.branchName.trim())) {
    return "Enter the branch to build from.";
  }
  if (s.mismatchedBuild && !s.allowMismatch) return "Confirm the build for another processor.";
  return null;
}
