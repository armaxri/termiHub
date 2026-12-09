/**
 * Switching an open serial tab's line ending (#7110) — what Enter sends —
 * and saving the switched ending back to its connection.
 *
 * The tab's ending lives in its per-tab terminal options; the terminal pushes
 * every change to the session (`set_session_line_ending`), whose `send_input`
 * choke point then applies it, so the switch is live. As with the baud rate
 * (#6931, #6945), saving is a separate, explicit step: a direct tab saves to
 * its local connection, an agent-hosted one to its agent definition.
 */
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { currentAgentsView, mirrorAgentIntent } from "@/store/agentsBridge";
import { currentSettingsView } from "@/store/settingsBridge";
import { updateAgentDefinition } from "@/services/api";
import { t, tf } from "@/i18n/catalog";
import { connectionConfigFields, readConfigString } from "@/utils/connectionConfigFields";
import { formatClock } from "@/components/Terminal/dropCopy";
import { resolveLineEnding } from "@/utils/lineEndings";
import { TERMINAL_NOTE_EVENT, type TerminalNoteDetail } from "@/services/serialLine";
import type { LineEnding, TerminalTab } from "@/types/terminal";

/** The endings the serial menu offers, in menu order. */
export const SERIAL_LINE_ENDINGS: readonly LineEnding[] = ["cr", "lf", "crlf"];

/** The short name of an ending, as the serial menu shows it. */
export function lineEndingShortLabel(ending: LineEnding): string {
  switch (ending) {
    case "cr":
      return t("serialLine.lineEnding.cr");
    case "lf":
      return t("serialLine.lineEnding.lf");
    case "crlf":
      return t("serialLine.lineEnding.crlf");
  }
}

/** The ending a tab sends now: its own, else the global default. */
export function liveLineEnding(tabId: string): LineEnding {
  return resolveLineEnding(
    useAppStore.getState().tabTerminalOptions[tabId]?.lineEnding,
    currentSettingsView().defaultLineEnding
  );
}

/**
 * Switch a tab's line ending. The terminal pushes it to the session; the
 * scrollback marks the change, as a line action does.
 */
export function switchLineEnding(tabId: string, ending: LineEnding): void {
  useAppStore.getState().setTabLineEnding(tabId, ending);
  const detail: TerminalNoteDetail = {
    tabId,
    text: tf("serialLine.marker.lineEnding", {
      ending: lineEndingShortLabel(ending),
      time: formatClock(new Date()),
    }),
  };
  window.dispatchEvent(new CustomEvent(TERMINAL_NOTE_EVENT, { detail }));
}

/** Where "Save … to the connection" writes the tab's ending. */
export type LineEndingSaveTarget =
  | { kind: "local"; connectionId: string; ending: LineEnding }
  | { kind: "agent"; agentId: string; definitionId: string; ending: LineEnding };

/**
 * Where the tab's switched ending can be saved, when it differs from the one
 * its saved connection stores. `undefined` when the tab has no switched
 * ending, no saved connection, or nothing differs.
 */
export function lineEndingSaveTarget(
  tab: Pick<TerminalTab, "id" | "connectionId" | "config" | "workspaceAgentRef"> | null | undefined
): LineEndingSaveTarget | undefined {
  if (!tab) return undefined;
  const ending = useAppStore.getState().tabTerminalOptions[tab.id]?.lineEnding;
  if (!ending) return undefined;
  if (tab.config.type === "serial") {
    if (!tab.connectionId) return undefined;
    const saved = currentConnectionsView().connections.find((c) => c.id === tab.connectionId);
    if (!saved || saved.terminalOptions?.lineEnding === ending) return undefined;
    return { kind: "local", connectionId: saved.id, ending };
  }
  if (
    tab.config.type === "remote-session" &&
    readConfigString(tab.config, "sessionType") === "serial"
  ) {
    const fields = connectionConfigFields(tab.config);
    const agentId = typeof fields.agentId === "string" ? fields.agentId : undefined;
    const definitionId =
      (typeof fields.definitionId === "string" ? fields.definitionId : undefined) ??
      (tab.workspaceAgentRef?.agentId === agentId
        ? tab.workspaceAgentRef?.definitionId
        : undefined);
    if (!agentId || !definitionId) return undefined;
    const def = currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === definitionId);
    if (!def || def.sessionType !== "serial") return undefined;
    if (def.terminalOptions?.lineEnding === ending) return undefined;
    return { kind: "agent", agentId, definitionId, ending };
  }
  return undefined;
}

async function saveToConnection(connectionId: string, ending: LineEnding): Promise<void> {
  const saved = currentConnectionsView().connections.find((c) => c.id === connectionId);
  if (!saved) return;
  const persisted = await useAppStore.getState().updateConnection({
    ...saved,
    terminalOptions: { ...saved.terminalOptions, lineEnding: ending },
  });
  const label = lineEndingShortLabel(ending);
  // toast-policy: off-screen (the saved connection is in the editor, not the tab)
  if (persisted) toast.success(tf("serialLine.lineEnding.saved", { ending: label }));
}

async function saveToAgentDefinition(
  agentId: string,
  definitionId: string,
  ending: LineEnding
): Promise<void> {
  const def = currentAgentsView().agentDefinitions[agentId]?.find((d) => d.id === definitionId);
  if (!def) return;
  const label = lineEndingShortLabel(ending);
  try {
    const updated = await updateAgentDefinition(agentId, {
      id: definitionId,
      terminal_options: { ...def.terminalOptions, lineEnding: ending },
    });
    mirrorAgentIntent("agent.updateDefinition", { id: agentId, definition: updated });
  } catch (err) {
    toast.failure({
      title: tf("serialLine.lineEnding.saveFailed", { ending: label }),
      reason: err,
      retry: () => void saveToAgentDefinition(agentId, definitionId, ending),
    });
    return;
  }
  // toast-policy: off-screen (the saved definition is in the agent tree, not the tab)
  toast.success(tf("serialLine.lineEnding.saved", { ending: label }));
}

/** Save the tab's ending to wherever {@link lineEndingSaveTarget} found. */
export function saveLineEnding(target: LineEndingSaveTarget): Promise<void> {
  return target.kind === "local"
    ? saveToConnection(target.connectionId, target.ending)
    : saveToAgentDefinition(target.agentId, target.definitionId, target.ending);
}
