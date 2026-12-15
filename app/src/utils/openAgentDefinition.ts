/**
 * Open a connection saved on a remote agent in a new tab: a remote session, or
 * for VNC/RDP a remote-desktop tab tunnelled through the agent (#3241). Shared
 * by the agent tree and the Favorites group (#7230).
 */
import { useAppStore } from "@/store/appStore";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import {
  agentGraphicalTabConfig,
  isAgentTunnelledGraphicalType,
} from "@/utils/agentGraphicalTunnel";
import { resolveAgentGraphicalSettings } from "@/utils/agentGraphicalSecret";
import { holdTypedGraphicalSecret } from "@/utils/graphicalSecret";
import { connectionTypeDisplayName } from "@/utils/connectionTypeDisplayName";
import { toastConnectCanceled } from "@/utils/connectCanceledToast";

/** Open the agent's definition; `onOpened` gets the new session tab (#7099). */
export function openAgentDefinition(
  agentId: string,
  def: AgentDefinitionInfo,
  onOpened?: (tabId: string) => void
): void {
  const { addTab, requestPassword } = useAppStore.getState();
  if (isAgentTunnelledGraphicalType(def.sessionType)) {
    // VNC/RDP under an agent runs on this computer and tunnels through the
    // agent's port forwarding (#3241) — a remote-desktop tab, not a session.
    // Its password comes from this computer's credential store or a prompt,
    // never from the agent host (#3803).
    void resolveAgentGraphicalSettings({
      agentId,
      definitionId: def.id,
      settings: def.config,
      requestPassword,
      label: def.name,
      transport: connectionTypeDisplayName(def.sessionType),
    }).then((resolved) => {
      if (resolved.status === "canceled") {
        // No tab opens: name the connection and offer to open it again (#5881).
        toastConnectCanceled(
          def.name,
          "prompt",
          { retry: () => openAgentDefinition(agentId, def) },
          `agent:${agentId}:${def.id}`
        );
        return;
      }
      const tabId = addTab(
        def.name,
        def.sessionType,
        agentGraphicalTabConfig(agentId, def.sessionType, resolved.settings),
        { contentType: "remote-desktop" }
      );
      // A typed password is saved only once the tab connects (#5197).
      holdTypedGraphicalSecret(tabId, resolved);
    });
    return;
  }
  const tabId = addTab(
    def.name,
    "remote-session",
    {
      type: "remote-session",
      config: {
        agentId,
        sessionType: def.sessionType as "shell" | "serial",
        ...(def.config as Record<string, unknown>),
        persistent: def.persistent,
        title: def.name,
        // Link the session to its source definition so reattach can
        // recover the persistent connectionId from listAgentSessions.
        definitionId: def.id,
      },
    },
    { terminalOptions: def.terminalOptions }
  );
  onOpened?.(tabId);
}
