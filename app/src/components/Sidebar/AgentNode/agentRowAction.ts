/**
 * The agent header's actions by state (#8257): one name and one glyph per
 * action, read by the row's hover action (`AgentHeaderAction`) and by its
 * menu (`AgentHeaderMenuItems`), so a failed agent's row and menu both say
 * "Reconnect" with the refresh glyph and a plain offline one both say
 * "Connect" with the Connect glyph.
 */
import { Plus, RefreshCw, Upload, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { connectionVerb } from "@/utils/connectionStateCopy";
import type { AgentHeaderView } from "./agentHeaderTypes";

/** Which action an agent header offers. */
export type AgentRowActionKind =
  | "cancel-connect"
  | "stop-reconnecting"
  | "new-connection"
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
  // After a failure (#1236): the same deed as Connect, named for the retry.
  reconnect: { label: "Reconnect", Icon: RefreshCw, testId: (id) => `agent-reconnect-${id}` },
  // The Connect glyph, as on every connection row and menu (#8266).
  connect: { label: "Connect", Icon: MEANING_ICONS.connect, testId: (id) => `agent-connect-${id}` },
  // A host without an agent (#5851).
  setup: { label: "Set up agent…", Icon: Upload, testId: (id) => `agent-setup-${id}` },
};

/**
 * The action an agent header offers in its state (#8251): Abort while it
 * connects, Stop reconnecting, New connection once connected, else what its
 * row presentation offers (Reconnect after a failure, Connect, Set up agent).
 * `null` while a setup installs it or the state offers nothing.
 */
export function agentRowActionKind(
  view: Pick<
    AgentHeaderView,
    "isConnected" | "isConnecting" | "isReconnecting" | "isDisconnected" | "rowPresentation"
  >
): AgentRowActionKind | null {
  if (view.isConnecting) return "cancel-connect";
  if (view.isReconnecting) return "stop-reconnecting";
  if (view.isConnected) return "new-connection";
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
