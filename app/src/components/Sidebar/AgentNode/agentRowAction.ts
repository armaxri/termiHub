/**
 * The agent header's actions by state (#8257): one name and one glyph per
 * action, read by the row's hover action (`AgentHeaderAction`) and by its
 * menu (`AgentHeaderMenuItems`), so a failed agent's row and menu both say
 * "Reconnect" with the refresh glyph and a plain offline one both say
 * "Connect" with the Connect glyph.
 */
import { Plus, Power, RefreshCw, Terminal, Upload, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { t } from "@/i18n/catalog";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { resolveAgentUpdateState, type AgentUpdateState } from "@/utils/agentVersion";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";

/** Which action an agent header offers. */
export type AgentRowActionKind =
  | "cancel-connect"
  | "stop-reconnecting"
  | "new-connection"
  | "update"
  | "reconnect"
  | "connect"
  | "setup";

/** One action's words, glyph and test-hook name. */
export interface AgentRowActionSpec {
  /** Its name: the hover action's accessible name and the menu item's words. */
  label: string;
  /** Its glyph, the same on the row and in the menu. */
  Icon: LucideIcon;
  /** Its hover action's test hook for an agent. */
  testId: (agentId: string) => string;
}

/**
 * Why a connected agent's one action is Update agent… (#8268): its hover
 * action's tooltip, and the reason a session or connection waits for it.
 */
export const UPDATE_REQUIRED_REASON =
  "this agent does not work with this termiHub until it is updated";

/** What a menu item that needs a working agent says while an update is required (#8268). */
export const UPDATE_AGENT_FIRST = "Update the agent first";

/** Every agent header action's name and glyph (#8257). */
export const AGENT_ROW_ACTIONS: Readonly<Record<AgentRowActionKind, AgentRowActionSpec>> = {
  // A connecting agent is no dead end: Abort (#1235; one verb, #7125).
  "cancel-connect": {
    label: connectionVerb("abort"),
    Icon: MEANING_ICONS.stop,
    testId: (id) => `agent-cancel-connect-${id}`,
  },
  "stop-reconnecting": {
    label: connectionVerb("stopReconnecting"),
    Icon: MEANING_ICONS.stop,
    testId: (id) => `agent-stop-reconnecting-${id}`,
  },
  "new-connection": {
    label: "New connection",
    Icon: Plus,
    testId: (id) => `agent-new-connection-${id}`,
  },
  // An agent that needs an update before it works: the update is its fix
  // (#8268). Its row action's hook differs from the menu item's `agent-update-<id>`.
  update: {
    label: "Update agent…",
    Icon: MEANING_ICONS.update,
    testId: (id) => `agent-update-required-${id}`,
  },
  // After a failure (#1236): the same deed as Connect, named for the retry.
  reconnect: { label: "Reconnect", Icon: RefreshCw, testId: (id) => `agent-reconnect-${id}` },
  // The Connect glyph, as on every connection row and menu (#8266).
  connect: { label: "Connect", Icon: MEANING_ICONS.connect, testId: (id) => `agent-connect-${id}` },
  // A host without an agent (#5851).
  setup: { label: "Set up agent…", Icon: Upload, testId: (id) => `agent-setup-${id}` },
};

/** One item of a connected agent's menu that is not a row action (#8522). */
export interface AgentMenuItemSpec {
  /** Its words. */
  label: string;
  /** Its glyph: one per meaning, so no two items beside each other share one. */
  Icon: LucideIcon;
  /** Its second line, when the label alone does not say what it does. */
  description?: string;
}

/**
 * A connected agent's own items (#8522), by name: one set of words and glyphs
 * for its row menu and the palette's agent commands. New shell session draws
 * the shell `>_` (an agent shell session shares the local-shell glyph) and
 * Running sessions… a list. Disconnect and Shut down agent… say how they
 * differ: Disconnect leaves the agent running, Shut down stops it on the host.
 */
export const AGENT_CONNECTED_ITEMS = {
  newShell: { label: "New shell session", Icon: Terminal },
  runningSessions: { label: "Running sessions…", Icon: MEANING_ICONS.runningSessions },
  refresh: { label: "Refresh sessions", Icon: RefreshCw },
  // The agent's crash reports, reachable after their one-time notice (#9170).
  crashReports: { label: "Crash reports…", Icon: MEANING_ICONS.crashReports },
  disconnect: {
    label: t("agent.disconnect.label"),
    Icon: MEANING_ICONS.disconnect,
    description: t("agent.disconnect.description"),
  },
  shutdown: {
    label: t("agent.shutdown.label"),
    Icon: Power,
    description: t("agent.shutdown.description"),
  },
} as const satisfies Record<string, AgentMenuItemSpec>;

/**
 * The action an agent header offers in its state (#8251): Abort while it
 * connects, Stop reconnecting, Update agent… on a connected agent that needs
 * an update before it works (#8268), New connection once connected, else what its
 * row presentation offers (Reconnect after a failure, Connect, Set up agent).
 * `null` while a setup installs it or the state offers nothing.
 */
export function agentRowActionKind(
  view: Pick<
    AgentHeaderView,
    | "isConnected"
    | "isConnecting"
    | "isReconnecting"
    | "isDisconnected"
    | "rowPresentation"
    | "updateRequired"
  >
): AgentRowActionKind | null {
  if (view.isConnecting) return "cancel-connect";
  if (view.isReconnecting) return "stop-reconnecting";
  if (view.isConnected) return view.updateRequired ? "update" : "new-connection";
  if (!view.isDisconnected) return null;
  const action = view.rowPresentation.action;
  return action === "reconnect" || action === "connect" || action === "setup" ? action : null;
}

/**
 * The connect item of a not-connected agent's menu: "Reconnect" when its row
 * offers Reconnect, else "Connect". Both run the same deed.
 */
export function agentMenuConnectKind(
  view: Pick<AgentHeaderView, "rowPresentation">
): "reconnect" | "connect" {
  return view.rowPresentation.action === "reconnect" ? "reconnect" : "connect";
}

/**
 * What each header action does with the row's own handlers: the hover
 * action's deed, and what the command palette asks the row to do (#8516).
 */
export function agentRowActionDeed(
  kind: AgentRowActionKind,
  actions: Pick<
    AgentHeaderActions,
    | "handleCancelConnect"
    | "handleStopReconnecting"
    | "handleNewConnection"
    | "handleOpenUpdate"
    | "handleConnect"
    | "openSetupDialog"
  >
): () => void | Promise<void> {
  switch (kind) {
    case "cancel-connect":
      return actions.handleCancelConnect;
    case "stop-reconnecting":
      return actions.handleStopReconnecting;
    case "new-connection":
      return () => actions.handleNewConnection(null);
    case "update":
      return actions.handleOpenUpdate;
    case "reconnect":
    case "connect":
      return actions.handleConnect;
    case "setup":
      return () => actions.openSetupDialog();
  }
}

/** Whether an agent offers or needs an update (#4038, #8268). */
export interface AgentUpdateFlags {
  /** Its version check; `unknown` while it is not connected. */
  updateState: AgentUpdateState;
  /** An outdated or incompatible agent offers Update agent… */
  canUpdateAgent: boolean;
  /** It does not work with this termiHub until it is updated. */
  updateRequired: boolean;
}

/**
 * An agent's update flags, checked against the desktop's version (#1347): the
 * agent row and the command palette read them alike (#8516). While the desktop
 * version is still loading, nothing is offered rather than a flash of
 * "incompatible".
 */
export function agentUpdateFlags(
  agent: Pick<RemoteAgentDefinition, "connectionState" | "capabilities">,
  desktopVersion: string | null | undefined
): AgentUpdateFlags {
  const updateState: AgentUpdateState =
    agent.connectionState === "connected"
      ? resolveAgentUpdateState(agent.capabilities?.agentVersion, desktopVersion)
      : "unknown";
  const canUpdateAgent =
    !!desktopVersion && (updateState === "update-available" || updateState === "incompatible");
  return {
    updateState,
    canUpdateAgent,
    updateRequired: canUpdateAgent && updateState === "incompatible",
  };
}
