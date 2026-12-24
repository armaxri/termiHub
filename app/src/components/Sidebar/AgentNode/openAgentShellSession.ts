import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import type { RemoteAgentDefinition } from "@/types/connection";
import { agentShellTabTitle, numberedTabTitle } from "@/utils/defaultTabTitle";

/**
 * Open a new shell session on a connected agent, in its default shell: the
 * agent menu's "New shell session" and the command palette's (#8516). The tab
 * is titled `<agent> · bash`, numbered when taken (#5829); the session on the
 * agent takes the same title, so its sidebar entry names the agent too.
 */
export function openAgentShellSession(
  agent: Pick<RemoteAgentDefinition, "id" | "name" | "capabilities">
): void {
  const state = useAppStore.getState();
  const defaultShell = agent.capabilities?.availableShells?.[0];
  const title = numberedTabTitle(
    agentShellTabTitle(agent.name, defaultShell),
    collectLiveTabs(state).map((t) => t.title)
  );
  state.addTab(title, "remote-session", {
    type: "remote-session",
    config: {
      agentId: agent.id,
      sessionType: "shell",
      shell: defaultShell,
      persistent: false,
      title,
    },
  });
}
