/**
 * Picking another serial port for a tab whose configured port is missing
 * (#6932): the "Use COM5" actions of the "Serial port not found" screen.
 *
 * The chosen port is put into the tab's in-memory config and a fresh connect
 * starts with it, so it holds for this session only. Saving it to the
 * connection is a separate, explicit choice. An agent-hosted serial tab
 * (#6956) works the same way; its connection is the agent definition it was
 * opened from, which lives on the agent.
 */
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { currentAgentsView, mirrorAgentIntent } from "@/store/agentsBridge";
import { listAgentSerialPorts, updateAgentDefinition } from "@/services/api";
import { tf } from "@/i18n/catalog";
import { connectionConfigFields, readConfigString } from "@/utils/connectionConfigFields";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { SerialPortDevice } from "@/utils/serialPorts";
import { markTerminalRefocusPending } from "@/components/Terminal/terminalRefocus";

/** Whether `config` is an agent-hosted serial session (#6956). */
function isAgentSerial(config: ConnectionConfig): boolean {
  return config.type === "remote-session" && readConfigString(config, "sessionType") === "serial";
}

/**
 * The settings with `port` set. An agent session opened ad hoc from the
 * agent's "New serial session" menu names its port `serialPort`, which is
 * kept in step so nothing reads the old one.
 */
function withPort(settings: Record<string, unknown>, port: string): Record<string, unknown> {
  return "serialPort" in settings ? { ...settings, port, serialPort: port } : { ...settings, port };
}

/** Reconnect `tabId` on serial port `port`, for this session only. */
export function connectTabOnSerialPort(tabId: string, port: string): void {
  const store = useAppStore.getState();
  const tab = collectLiveTabs(store).find((t) => t.id === tabId);
  if (!tab || (tab.config.type !== "serial" && !isAgentSerial(tab.config))) return;
  const settings = withPort(connectionConfigFields(tab.config), port);
  store.setTabConnectionConfig(tabId, { ...tab.config, config: settings } as ConnectionConfig);
  markTerminalRefocusPending(tabId);
  store.startFreshShellForTab(tabId);
}

/** Write `port` into the saved connection `connectionId` (the explicit "Save" step). */
export async function saveSerialPortToConnection(
  connectionId: string,
  port: string
): Promise<void> {
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!saved) return;
  const persisted = await useAppStore.getState().updateConnection({
    ...saved,
    config: { ...saved.config, config: { ...saved.config.config, port } },
  });
  // toast-policy: off-screen (the saved connection is in the editor, not the tab)
  if (persisted) toast.success(tf("serialPort.pick.saved", { port }));
}

/** The agent definition an agent-hosted serial tab was opened from (#6956). */
export interface SerialAgentDefinitionRef {
  agentId: string;
  definitionId: string;
}

/**
 * The serial agent definition `tab` was opened from, when it still exists on
 * the agent: the "Save to connection" target of an agent-hosted tab (#6956).
 * A workspace-restored tab names it in `workspaceAgentRef`. `undefined` for a
 * direct tab and for an ad-hoc agent session.
 */
export function serialAgentDefinitionOf(
  tab: Pick<TerminalTab, "config" | "workspaceAgentRef"> | undefined
): SerialAgentDefinitionRef | undefined {
  if (!tab || !isAgentSerial(tab.config)) return undefined;
  const agentId = readConfigString(tab.config, "agentId");
  if (!agentId) return undefined;
  const definitionId =
    readConfigString(tab.config, "definitionId") ??
    (tab.workspaceAgentRef?.agentId === agentId ? tab.workspaceAgentRef.definitionId : undefined);
  if (!definitionId) return undefined;
  const def = findDefinition(agentId, definitionId);
  return def && def.sessionType === "serial" ? { agentId, definitionId } : undefined;
}

function findDefinition(agentId: string, definitionId: string): AgentDefinitionInfo | undefined {
  return currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === definitionId);
}

/** The save target of the live tab `tabId`, see {@link serialAgentDefinitionOf}. */
export function serialAgentDefinitionOfTab(tabId: string): SerialAgentDefinitionRef | undefined {
  const tab = collectLiveTabs(useAppStore.getState()).find((t) => t.id === tabId);
  return serialAgentDefinitionOf(tab);
}

/**
 * Write `port` into an agent definition (#6956), through the agent's
 * `connections.update` (the path #6945 saves a baud rate with), and refresh
 * the agent tree with the definition the agent returns. A failure says so,
 * with Retry.
 */
export async function saveSerialPortToAgentDefinition(
  { agentId, definitionId }: SerialAgentDefinitionRef,
  port: string
): Promise<void> {
  const def = findDefinition(agentId, definitionId);
  if (!def) return;
  try {
    const updated = await updateAgentDefinition(agentId, {
      id: definitionId,
      config: { ...def.config, port },
    });
    mirrorAgentIntent("agent.updateDefinition", { id: agentId, definition: updated });
  } catch (err) {
    toast.failure({
      title: tf("serialPort.pick.saveFailed", { port }),
      reason: err,
      retry: () => void saveSerialPortToAgentDefinition({ agentId, definitionId }, port),
    });
    return;
  }
  // toast-policy: off-screen (the saved definition is in the agent tree, not the tab)
  toast.success(tf("serialPort.pick.saved", { port }));
}

/**
 * Lists `agentId`'s host ports for the picks (#6956): with their devices from
 * an agent on protocol 0.52.0, bare paths from an older one, and the agent's
 * connect-time snapshot from one too old to list them on demand.
 */
export function agentSerialPortLister(
  agentId: string
): () => Promise<ReadonlyArray<string | SerialPortDevice>> {
  return async () => {
    const result = await listAgentSerialPorts(agentId);
    if (result.supported) return result.details ?? result.ports;
    const agent = currentAgentsView().remoteAgents.find((a) => a.id === agentId);
    return agent?.capabilities?.availableSerialPorts ?? [];
  };
}
