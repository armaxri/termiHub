import { Pencil, Plus, Server, type LucideIcon } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import type { AgentSetupPhase } from "@/store/agentSetupStatus";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import { readConfigString } from "@/utils/connectionConfigFields";
import { canUseAsRemoteAgent, remoteAgentPrefillFromSsh } from "@/utils/remoteAgentFromSsh";
import { classifyAgentError } from "@/utils/classifyAgentError";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import { t, tf } from "@/i18n/catalog";
import { agentRowPresentation } from "@/components/Sidebar/AgentNode/agentRowPresentation";
import { agentHeaderMarkState } from "@/components/Sidebar/AgentNode/AgentHeaderMark";
import {
  AGENT_CONNECTED_ITEMS,
  agentRowActionKind,
  agentUpdateFlags,
  type AgentMenuItemSpec,
  type AgentRowActionKind,
} from "@/components/Sidebar/AgentNode/agentRowAction";
import { requestAgentRowAction } from "@/components/Sidebar/AgentNode/agentRowRequest";
import { openAgentShellSession } from "@/components/Sidebar/AgentNode/openAgentShellSession";
import { openAgentCrashReports } from "@/components/Diagnostics/diagnosticsDialogStore";
import { openAgentSessionIn, type OpenTabPlace } from "@/store/openTabPlaces";
import { PICKERS, type PaletteEntry } from "./paletteEntry";

/** What the palette's remote agent entries are made from. */
export interface AgentPaletteSources {
  remoteAgents: readonly RemoteAgentDefinition[];
  /** Connections saved on the agents, as "Toggle favorite…" lists them (#7237). */
  agentCandidates: readonly AgentFavoriteCandidate[];
  /** A setup running on (or just finished on) an agent's host, by agent id (#5906). */
  setupPhases: Readonly<Record<string, AgentSetupPhase>>;
  /** The desktop's version, which an agent's version is checked against (#1347). */
  desktopVersion: string | null | undefined;
  /** The saved connections, whose SSH ones can start a remote agent (#9470). */
  connections?: readonly SavedConnection[];
}

/** An agent's state and its row's one action, as its row shows them. */
interface AgentPaletteState {
  state: string;
  action: AgentRowActionKind | null;
  updateRequired: boolean;
}

/**
 * The agent's state word and its row's hover action (#8251), from what the app
 * keeps of it: its connection state, its stored last error, a running setup
 * and its version check. The row's mark gives the word; a connected agent
 * that needs an update says so first (#8268).
 */
export function agentPaletteState(
  agent: RemoteAgentDefinition,
  setupPhase: AgentSetupPhase | undefined,
  desktopVersion: string | null | undefined
): AgentPaletteState {
  const notInstalled =
    !!agent.lastError && classifyAgentError(agent.lastError).category === "agent-missing";
  const rowPresentation = agentRowPresentation(
    agent.connectionState,
    !!agent.lastError,
    notInstalled,
    setupPhase
  );
  const { updateState, updateRequired } = agentUpdateFlags(agent, desktopVersion);
  const isConnected = agent.connectionState === "connected";
  const action = agentRowActionKind({
    isConnected,
    isConnecting: agent.connectionState === "connecting",
    isReconnecting: agent.connectionState === "reconnecting",
    isDisconnected: agent.connectionState === "disconnected",
    rowPresentation,
    updateRequired,
  });
  const mark = agentHeaderMarkState({
    view: { isConnected, rowPresentation, setupElapsed: null },
    unverified: agent.unverifiedInstall === true,
    updateState,
    stagedUpdate: null,
  });
  const state =
    mark.kind === "required"
      ? t("agent.palette.updateRequired")
      : mark.kind === "warning" || mark.kind === "update"
        ? rowPresentation.label
        : mark.text;
  return { state, action, updateRequired };
}

/**
 * What Enter on an agent does: its row's hover action (#8516). New connection
 * opens the agent's connection editor, as the row does; every other action
 * runs on the agent's row, with its own handlers, which the palette shows.
 */
export function runAgentRowEntry(entry: Extract<PaletteEntry, { kind: "agent" }>): void {
  if (entry.action === null) return;
  if (entry.action === "new-connection") {
    useAppStore.getState().openAgentDefinitionEditorTab(entry.agentId, "new", null);
  } else {
    requestAgentRowAction(entry.agentId, entry.action);
  }
}

/**
 * An agent's entries (#8516): the agent itself, whose Enter does its row's
 * action, then the items of its row's menu, so typing its name finds them.
 * While it is connected, New shell session, Crash reports… and Disconnect come in the menu's
 * order, with the menu's words, glyphs and second lines (#8562); then Edit.
 * Each leads with the agent's name and says its action at the end, as an
 * automation does; the empty list shows only the agent's own row (#8737).
 */
function agentEntries(agent: RemoteAgentDefinition, src: AgentPaletteSources): PaletteEntry[] {
  const { state, action, updateRequired } = agentPaletteState(
    agent,
    src.setupPhases[agent.id],
    src.desktopVersion
  );
  const words = [agent.config.host, agent.description ?? "", t("agent.palette.words")];
  const entry = (
    verb: string,
    does: string,
    phrase: string,
    icon: LucideIcon,
    run: () => void,
    description?: string
  ): PaletteEntry => ({
    kind: "command",
    key: `command:${verb}-agent-${agent.id}`,
    label: agent.name,
    does,
    subject: `agent:${agent.id}`,
    searchText: phrase,
    accelerator: null,
    available: true,
    aliases: words,
    icon,
    ...(description ? { description } : {}),
    agent: true,
    run,
  });
  /** A connected agent's menu item, as the menu says and draws it (#8562). */
  const menuItem = (verb: string, spec: AgentMenuItemSpec, run: () => void) =>
    entry(
      verb,
      spec.label,
      tf("agent.palette.item", { item: spec.label, name: agent.name }),
      spec.Icon,
      run,
      spec.description
    );
  const entries: PaletteEntry[] = [
    {
      kind: "agent",
      key: `agent:${agent.id}`,
      label: agent.name,
      aliases: words,
      agentId: agent.id,
      state,
      action,
    },
  ];
  if (agent.connectionState === "connected") {
    // The menu's order (#8522): the work first, its lifecycle last.
    if (!updateRequired) {
      entries.push(
        menuItem("new-shell", AGENT_CONNECTED_ITEMS.newShell, () => openAgentShellSession(agent))
      );
    }
    // Its crash reports stay reachable after their notice (#9170).
    entries.push(
      menuItem("crash-reports", AGENT_CONNECTED_ITEMS.crashReports, () =>
        openAgentCrashReports(agent.id)
      ),
      menuItem("disconnect", AGENT_CONNECTED_ITEMS.disconnect, () =>
        requestAgentRowAction(agent.id, "disconnect")
      )
    );
  }
  entries.push(
    entry(
      "edit",
      t("agent.palette.does.edit"),
      tf("agent.palette.edit", { name: agent.name }),
      Pencil,
      () => useAppStore.getState().openConnectionEditorTab(agent.id)
    )
  );
  return entries;
}

/** "New remote agent…", as the Remote agents section's "+" (#8516). */
function newAgentEntry(): PaletteEntry {
  const label = t("agent.palette.new");
  return {
    kind: "command",
    key: "command:new-remote-agent",
    label,
    // A key the user bound to it (#9777).
    accelerator: getActionAccelerator("new-remote-agent"),
    available: true,
    aliases: [label, t("agent.palette.words")],
    icon: Plus,
    agent: true,
    run: () => useAppStore.getState().openConnectionEditorTab("new-remote-agent"),
  };
}

/**
 * "Use SSH connection as remote agent…" (#9470), as a saved SSH connection's
 * row menu offers it: picks the connection, then opens New remote agent
 * copied from it.
 */
function agentFromSshEntry(connections: readonly SavedConnection[]): PaletteEntry[] {
  // Listed only when there is an SSH connection to pick.
  if (!connections.some(canUseAsRemoteAgent)) return [];
  return [
    {
      kind: "command",
      key: "command:agent-from-ssh",
      label: PICKERS["agent-from-ssh"].title,
      // A key the user bound to it (#9548).
      accelerator: getActionAccelerator("agent-from-ssh"),
      available: true,
      aliases: [...(PICKERS["agent-from-ssh"].aliases ?? [])],
      icon: Server,
      agent: true,
      picker: "agent-from-ssh",
      run: () => {},
    },
  ];
}

/** The "Use SSH connection as remote agent…" picker: each saved SSH connection (#9470). */
export function agentFromSshEntries(connections: readonly SavedConnection[]): PaletteEntry[] {
  return connections.filter(canUseAsRemoteAgent).map((conn) => ({
    kind: "command",
    key: `agent-from-ssh:${conn.id}`,
    label: conn.name,
    accelerator: null,
    available: true,
    aliases: [readConfigString(conn.config, "host") ?? ""].filter(Boolean),
    icon: Server,
    run: () =>
      useAppStore
        .getState()
        .openConnectionEditorTab(
          "new-remote-agent",
          null,
          undefined,
          remoteAgentPrefillFromSsh(conn)
        ),
  }));
}

/**
 * The palette's "Remote agents" part (#8516): each agent and its actions, then
 * making a new one, blank or from a saved SSH connection (#9470).
 */
export function remoteAgentEntries(src: AgentPaletteSources): PaletteEntry[] {
  return [
    ...src.remoteAgents.flatMap((agent) => agentEntries(agent, src)),
    newAgentEntry(),
    ...agentFromSshEntry(src.connections ?? []),
  ];
}

/**
 * The connections saved on the agents (#8516), as a saved connection is
 * listed, naming the agent they open on, each with its open session tab when
 * `tabPlaces` are given (#9224). The empty window lists the same entries
 * (#9171), without tabs.
 */
export function agentConnectionEntries(
  candidates: readonly AgentFavoriteCandidate[],
  tabPlaces?: readonly OpenTabPlace[],
  activeTabGroupId = ""
): Extract<PaletteEntry, { kind: "agent-connection" }>[] {
  return candidates.map((candidate) => ({
    kind: "agent-connection",
    key: `agent-connection:${candidate.agent.id}:${candidate.definitionId}`,
    label: candidate.details.name,
    agentName: candidate.agent.name,
    agentId: candidate.agent.id,
    definitionId: candidate.definitionId,
    details: candidate.details,
    aliases: [candidate.agent.name, candidate.agent.config.host],
    ...(tabPlaces
      ? {
          openTab: openAgentSessionIn(
            tabPlaces,
            activeTabGroupId,
            candidate.agent.id,
            candidate.definitionId
          ),
        }
      : {}),
  }));
}
