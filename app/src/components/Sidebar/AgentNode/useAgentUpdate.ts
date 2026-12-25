import { useState, useCallback } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { frontendLog } from "@/utils/frontendLog";
import { RemoteAgentDefinition } from "@/types/connection";
import { listAgentHosts, type ConnectedHost } from "@/services/api";
import type { RemoteAgentConfig } from "@/types/terminal";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { errorMessage } from "@/utils/errorMessage";
import { quoteName } from "@/utils/joinWords";

/** The Update agent dialog's payload and how "Update agent…" prepares it (#4038). */
export function useAgentUpdate(agent: RemoteAgentDefinition) {
  const requestPassword = useAppStore((s) => s.requestPassword);
  // Update dialog payload (#4038): the SSH config with its password resolved and
  // the other hosts attached to the agent, captured when "Update agent…" runs.
  const [updateDialog, setUpdateDialog] = useState<{
    config: RemoteAgentConfig;
    otherHosts: ConnectedHost[];
  } | null>(null);

  // Open the Update dialog (#4038). The update re-uses the SSH config, so a
  // password agent resolves its password first (stored credential, else a
  // prompt), exactly like a connect. Then `agent.list_connections` (minus this
  // desktop) tells the dialog whether to warn about other connected termiHubs.
  const handleOpenUpdate = useCallback(async () => {
    const proceed = await ensureCredentialStoreUnlocked({
      authMethod: agent.config.authMethod,
      savePassword: agent.config.savePassword === true,
      credentialRef: agent.config.credentialRef,
    });
    if (!proceed) return;
    try {
      const config: RemoteAgentConfig = { ...agent.config };
      if (config.authMethod === "password" && !config.password) {
        const resolution = await resolveConnectionCredential(
          agent.id,
          config.authMethod,
          config.savePassword === true,
          config.credentialRef
        );
        if (resolution.usedStoredCredential && resolution.password) {
          config.password = resolution.password;
        } else {
          const answer = await requestPassword(config.host, config.username, "", "password", {
            label: agent.name,
          });
          if (!answer || !answer.password) return;
          config.password = answer.password;
        }
      }
      const otherHosts = await listAgentHosts(agent.id);
      setUpdateDialog({ config, otherHosts });
    } catch (err) {
      frontendLog("agent_node", `Failed to prepare agent update: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't check who is connected to ${quoteName(agent.name)}`,
        reason: err,
      });
    }
  }, [agent.id, agent.name, agent.config, requestPassword]);

  return { updateDialog, setUpdateDialog, handleOpenUpdate };
}

/** What {@link useAgentUpdate} returns. */
export type AgentUpdate = ReturnType<typeof useAgentUpdate>;
