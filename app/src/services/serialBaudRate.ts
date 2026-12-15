/**
 * Switching an open serial tab's baud rate (#6931), and saving the switched
 * rate back to its connection.
 *
 * The switch itself is a serial line action (`setBaudRate`, see
 * {@link runSerialLineAction}); the backend reports the port's rate in the
 * line state only when it can switch it in place, so the menus offer the
 * switch exactly then. Saving is a separate, explicit step: a switched rate
 * holds for this session only until the user saves it.
 */
import { create } from "zustand";
import { toast } from "@/components/ui";
import { getComposedLayout, useAppStore } from "@/store/appStore";
import { findLeafByTab } from "@/utils/panelTree";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { tf } from "@/i18n/catalog";
import { connectionConfigFields, readConfigString } from "@/utils/connectionConfigFields";
import { currentAgentsView, mirrorAgentIntent } from "@/store/agentsBridge";
import { updateAgentDefinition } from "@/services/api";
import { runSerialLineAction, useSerialLineStore } from "@/services/serialLine";
import type { TerminalTab } from "@/types/terminal";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

/** A serial tab and its session. */
export interface SerialTabRef {
  id: string;
  sessionId: string;
}

interface BaudRatePromptStore {
  /** The tab whose "Custom rate…" dialog is open, if any. */
  tab: SerialTabRef | null;
  open: (tab: SerialTabRef) => void;
  close: () => void;
}

/**
 * The open "Custom rate…" dialog. Menus close when a row is chosen, so the
 * dialog lives outside them and is opened through this store.
 */
export const useBaudRatePrompt = create<BaudRatePromptStore>((set) => ({
  tab: null,
  open: (tab) => set({ tab }),
  close: () => set({ tab: null }),
}));

/** Switch a serial tab's open port to `rate`. */
export function switchBaudRate(tab: SerialTabRef, rate: number): Promise<void> {
  return runSerialLineAction(tab, { kind: "setBaudRate", baudRate: rate });
}

/** The rate a session's port currently runs at, when it can be switched live. */
export function useLiveBaudRate(sessionId: string | null | undefined): number | undefined {
  return useSerialLineStore((s) => (sessionId ? s.states[sessionId]?.baudRate : undefined));
}

/** The rate a config stores, as a number, or `undefined` when it has none. */
export function configuredBaudRate(config: TerminalTab["config"] | undefined): number | undefined {
  if (!config) return undefined;
  const raw = connectionConfigFields(config).baudRate;
  const rate = typeof raw === "string" ? Number(raw) : raw;
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

/**
 * Where "Save … baud to the connection" writes (#6931, #6945): a direct tab's
 * saved local connection, or the agent definition an agent-hosted tab was
 * opened from (its definition lives on the agent).
 */
export type BaudRateSaveTarget =
  | { kind: "local"; connectionId: string; rate: number }
  | { kind: "agent"; agentId: string; definitionId: string; rate: number };

/** The agent definition an agent-hosted serial tab was opened from, if known. */
function agentDefinitionOf(
  tab: Pick<TerminalTab, "config" | "workspaceAgentRef">
): AgentDefinitionInfo | undefined {
  const fields = connectionConfigFields(tab.config);
  const agentId = typeof fields.agentId === "string" ? fields.agentId : undefined;
  const definitionId =
    (typeof fields.definitionId === "string" ? fields.definitionId : undefined) ??
    (tab.workspaceAgentRef?.agentId === agentId ? tab.workspaceAgentRef?.definitionId : undefined);
  if (!agentId || !definitionId) return undefined;
  return currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === definitionId);
}

/**
 * Where the live rate can be saved, when it differs from the one the tab's
 * saved connection stores, so "Save to connection" is worth offering.
 * `undefined` when the tab has no saved connection — local, or an agent
 * definition (#6945) — or nothing differs.
 */
export function baudRateSaveTarget(
  tab: Pick<TerminalTab, "connectionId" | "config" | "workspaceAgentRef"> | null | undefined,
  liveRate: number | undefined
): BaudRateSaveTarget | undefined {
  if (!tab || liveRate === undefined) return undefined;
  if (tab.config.type === "serial") {
    if (!tab.connectionId) return undefined;
    const saved = currentConnectionsView().connections.find((c) => c.id === tab.connectionId);
    if (!saved || configuredBaudRate(saved.config) === liveRate) return undefined;
    return { kind: "local", connectionId: saved.id, rate: liveRate };
  }
  if (
    tab.config.type === "remote-session" &&
    readConfigString(tab.config, "sessionType") === "serial"
  ) {
    const def = agentDefinitionOf(tab);
    if (!def || def.sessionType !== "serial") return undefined;
    if (definitionBaudRate(def) === liveRate) return undefined;
    const agentId = connectionConfigFields(tab.config).agentId as string;
    return { kind: "agent", agentId, definitionId: def.id, rate: liveRate };
  }
  return undefined;
}

/** The rate an agent definition stores, as a number, or `undefined`. */
function definitionBaudRate(def: AgentDefinitionInfo): number | undefined {
  return configuredBaudRate({ type: "serial", config: def.config });
}

/**
 * The live rate when it differs from the saved one, see
 * {@link baudRateSaveTarget}.
 */
export function unsavedBaudRate(
  tab: Pick<TerminalTab, "connectionId" | "config" | "workspaceAgentRef"> | null | undefined,
  liveRate: number | undefined
): number | undefined {
  return baudRateSaveTarget(tab, liveRate)?.rate;
}

/** A tab of the current layout by id (read once, for a menu that is open). */
export function tabById(tabId: string): TerminalTab | undefined {
  const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
  return leaf?.tabs.find((t) => t.id === tabId);
}

/** Write `rate` into the tab's saved connection (the explicit "Save" step). */
export async function saveBaudRateToConnection(connectionId: string, rate: number): Promise<void> {
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!saved) return;
  const persisted = await useAppStore.getState().updateConnection({
    ...saved,
    config: { ...saved.config, config: { ...saved.config.config, baudRate: String(rate) } },
  });
  // toast-policy: off-screen (the saved connection is in the editor, not the tab)
  if (persisted) toast.success(tf("serialLine.baudRate.saved", { rate }));
}

/**
 * Write `rate` into an agent definition's `baudRate` (#6945), through the
 * agent's `connections.update`, and refresh the agent tree with the
 * definition the agent returns. The stored value keeps its type: the editor
 * stores a string, a protocol client may store a number.
 */
export async function saveBaudRateToAgentDefinition(
  agentId: string,
  definitionId: string,
  rate: number
): Promise<void> {
  const def = currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === definitionId);
  if (!def) return;
  const baudRate = typeof def.config.baudRate === "string" ? String(rate) : rate;
  try {
    const updated = await updateAgentDefinition(agentId, {
      id: definitionId,
      config: { ...def.config, baudRate },
    });
    mirrorAgentIntent("agent.updateDefinition", { id: agentId, definition: updated });
  } catch (err) {
    toast.failure({
      title: tf("serialLine.baudRate.saveFailed", { rate }),
      reason: err,
      retry: () => void saveBaudRateToAgentDefinition(agentId, definitionId, rate),
    });
    return;
  }
  // toast-policy: off-screen (the saved definition is in the agent tree, not the tab)
  toast.success(tf("serialLine.baudRate.saved", { rate }));
}

/** Save the live rate to wherever {@link baudRateSaveTarget} found. */
export function saveBaudRate(target: BaudRateSaveTarget): Promise<void> {
  return target.kind === "local"
    ? saveBaudRateToConnection(target.connectionId, target.rate)
    : saveBaudRateToAgentDefinition(target.agentId, target.definitionId, target.rate);
}
