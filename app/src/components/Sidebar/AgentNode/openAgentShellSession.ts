import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import type { AgentSettings, RemoteAgentDefinition } from "@/types/connection";
import { agentShellTabTitle, numberedTabTitle } from "@/utils/defaultTabTitle";

type ShellAgent = Pick<RemoteAgentDefinition, "id" | "name" | "capabilities"> & {
  agentSettings: Pick<AgentSettings, "defaultShell" | "startingDirectory">;
};

/**
 * The shell a new session on `agent` opens: the agent's Default shell setting
 * when the agent lists that shell (or lists none, so a typed shell is all
 * there is), else the first shell it lists (#9466).
 */
export function agentNewSessionShell(agent: ShellAgent): string | undefined {
  const shells = agent.capabilities?.availableShells ?? [];
  const preferred = agent.agentSettings.defaultShell?.trim();
  if (preferred && (shells.length === 0 || shells.includes(preferred))) return preferred;
  return shells[0];
}

/**
 * The agent's Starting directory setting for new sessions (#9466), or
 * `undefined` when blank so the shell starts in its own default.
 */
export function agentNewSessionDirectory(agent: ShellAgent): string | undefined {
  const dir = agent.agentSettings.startingDirectory?.trim();
  return dir ? dir : undefined;
}

/**
 * Open a new shell session on a connected agent, in the shell and starting
 * directory its Agent settings name (#9466): the agent menu's "New shell
 * session" and the command palette's (#8516). The tab is titled
 * `<agent> · bash`, numbered when taken (#5829); the session on the agent
 * takes the same title, so its sidebar entry names the agent too.
 */
export function openAgentShellSession(agent: ShellAgent): void {
  const state = useAppStore.getState();
  const shell = agentNewSessionShell(agent);
  const startingDirectory = agentNewSessionDirectory(agent);
  const title = numberedTabTitle(
    agentShellTabTitle(agent.name, shell),
    collectLiveTabs(state).map((t) => t.title)
  );
  state.addTab(title, "remote-session", {
    type: "remote-session",
    config: {
      agentId: agent.id,
      sessionType: "shell",
      shell,
      ...(startingDirectory ? { startingDirectory } : {}),
      persistent: false,
      title,
    },
  });
}
