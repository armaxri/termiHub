/**
 * Whether a network tool can run where it is set to run (#8337): the one check
 * every tool panel's Start and the "Run on" bar's notice share.
 *
 * A run on an agent that is not connected fails, so while the chosen agent is
 * offline (or still connecting) Start is unavailable: `aria-disabled`, still
 * reachable by keyboard, and described by the run bar's notice, which says why
 * and offers the way forward (Connect agent, or another place to run on).
 */

import { useContext } from "react";

import { t, tf } from "@/i18n/catalog";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useRunLocationStore } from "@/store/runLocationStore";
import type { NetworkTool } from "@/types/terminal";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import { runLocationAgentState, type RunLocationAgentState } from "./networkToolLocation";
import { NetworkToolTabContext, useTabRunLocation } from "./networkToolTab";

/** Why a tool cannot run where it is set to, and what the notice says. */
export interface RunLocationBlock {
  agentId: string;
  /** The agent's name. */
  name: string;
  /** `disconnected`: offline, Connect agent fixes it. `connecting`: wait. */
  state: Exclude<RunLocationAgentState["state"], "connected">;
  /** The notice's heading: the agent's state. */
  heading: string;
  /** Why Start is unavailable and the way forward; Start's description. */
  reason: string;
  /** The id of the element that shows {@link reason}. */
  reasonId: string;
}

/** Props a panel spreads on its Start while the run location blocks it. */
export interface RunLocationStartProps {
  "aria-disabled"?: true;
  "aria-describedby"?: string;
  "data-blocked"?: "run-location";
}

/** What {@link useRunLocationReady} returns. */
export interface RunLocationReadiness {
  /** The tool can run where it is set to run now. */
  ready: boolean;
  /** Why it cannot, or `null` when it can. */
  block: RunLocationBlock | null;
  /** Spread on Start: aria-disabled and described by the reason while blocked. */
  startProps: RunLocationStartProps;
}

/**
 * The id of the element that says why `tool`'s Start is unavailable. The run
 * bar and the panel's Start compute it alike: per tab, as a hidden tab stays
 * mounted with its own Start (#6871).
 */
export function runLocationReasonId(tool: NetworkTool, tabId: string | null): string {
  return `network-runloc-why-${tabId ?? "panel"}-${tool}`;
}

/** The block for an agent `state`, or `null` when the tool can run (#8337). */
export function runLocationBlock(
  agentState: RunLocationAgentState | null,
  reasonId: string
): RunLocationBlock | null {
  if (!agentState || agentState.state === "connected") return null;
  const { agentId, name, state } = agentState;
  return state === "disconnected"
    ? {
        agentId,
        name,
        state,
        heading: tf("networkTool.runOn.agentOffline", { agent: name }),
        reason: t("networkTool.runOn.agentOfflineReason"),
        reasonId,
      }
    : {
        agentId,
        name,
        state,
        heading: tf("networkTool.runOn.agentConnecting", { agent: name }),
        reason: t("networkTool.runOn.agentConnectingReason"),
        reasonId,
      };
}

const READY: RunLocationReadiness = { ready: true, block: null, startProps: {} };

/**
 * Whether `tool` can run where it is set to run (#8337): the tab's own place
 * (`tabLocation`, else the tab's context), else the tool's "Run on" choice.
 */
export function useRunLocationReady(
  tool: NetworkTool,
  tabLocation?: RunLocation
): RunLocationReadiness {
  const contextLocation = useTabRunLocation();
  const tabId = useContext(NetworkToolTabContext);
  const toolLocation = useRunLocationStore((s) => s.networkToolLocations[tool]);
  const { remoteAgents } = useProjectedAgents();
  const location = tabLocation ?? contextLocation ?? toolLocation ?? THIS_COMPUTER;
  const block = runLocationBlock(
    runLocationAgentState(location, remoteAgents),
    runLocationReasonId(tool, tabId)
  );
  if (!block) return READY;
  return {
    ready: false,
    block,
    startProps: {
      "aria-disabled": true,
      "aria-describedby": block.reasonId,
      "data-blocked": "run-location",
    },
  };
}
