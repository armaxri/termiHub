/**
 * What the last setup of an agent was started with (#7326), so "Set up again"
 * after a failed or cancelled setup opens the dialog on the same choices
 * instead of its defaults. Session-only, like the setup status: nothing is
 * persisted. The target build is not kept: the host is detected afresh, and a
 * build for another processor is confirmed afresh.
 */

/** The choices a setup run was started with. */
export interface AgentSetupChoices {
  binarySource: "github" | "branch" | "local";
  branchName: string;
  localBinaryPath: string;
  installService: boolean;
}

const choices = new Map<string, AgentSetupChoices>();

/** Keep what a setup of `agentId` was started with. */
export function rememberAgentSetupChoices(agentId: string, made: AgentSetupChoices): void {
  choices.set(agentId, { ...made });
}

/** What the agent's last setup in this session was started with, if any. */
export function previousAgentSetupChoices(agentId: string): AgentSetupChoices | undefined {
  return choices.get(agentId);
}

/** Forget every agent's choices (tests). */
export function forgetAgentSetupChoices(): void {
  choices.clear();
}
