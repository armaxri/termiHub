import { useCallback } from "react";
import { PlugZap } from "lucide-react";
import { toast } from "@/components/ui";
import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useAppStore } from "@/store/appStore";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useRunLocationStore } from "@/store/runLocationStore";
import { setNetworkToolRunLocation } from "@/services/networkApi";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import type { NetworkTool } from "@/types/terminal";
import { NETWORK_TOOL_TAB_LABEL } from "@/utils/networkToolTabTitle";
import { NETWORK_TOOL_LOCATION, runLocationAgentState } from "./networkToolLocation";

interface NetworkToolRunLocationProps {
  tool: NetworkTool;
  /** The tab the control sits in; needed to change a tab's own location. */
  tabId?: string;
  /**
   * The tab's own run location (#6878): the control then shows and changes
   * that, never the tool's choice that its other tabs follow.
   */
  tabLocation?: RunLocation;
}

/**
 * The "Run on" control for a network-tool panel (#2191): choose whether the
 * tool runs on this computer or a connected agent. Defaults to This computer;
 * a desktop-only tool (the HTTP monitor, whose monitors each pick their own
 * run location) offers only This computer and shows why, per Open Design
 * Decision #4.
 *
 * The choice is recorded on the desktop backend (which routes the tool's next
 * invocation) and mirrored in {@link useRunLocationStore} so the selector keeps
 * showing the chosen vantage. The update is optimistic and rolls back on a
 * backend failure.
 *
 * A tab opened on an agent (#6878) has a location of its own: the control
 * shows and changes it for that tab alone, marked "This tab only". When the
 * chosen agent is not connected, the control says so and offers **Connect
 * agent**, so a run never fails for that reason unexplained.
 */
export function NetworkToolRunLocation({ tool, tabId, tabLocation }: NetworkToolRunLocationProps) {
  const info = NETWORK_TOOL_LOCATION[tool];
  const { remoteAgents: agents } = useProjectedAgents();
  const toolValue = useRunLocationStore((s) => s.networkToolLocations[tool]) ?? THIS_COMPUTER;
  const setLocation = useRunLocationStore((s) => s.setNetworkToolLocation);
  const setTabLocation = useAppStore((s) => s.setNetworkToolTabRunLocation);
  const connectAgent = useConnectAgent();
  const tabOwned = tabLocation !== undefined;
  const value = tabLocation ?? toolValue;
  const agentState = runLocationAgentState(value, agents);

  const handleChange = useCallback(
    (location: RunLocation) => {
      // A tab with its own location keeps it to itself (#6878).
      if (tabOwned) {
        if (tabId) setTabLocation(tabId, location);
        return;
      }
      const key = info?.backendKey;
      // Desktop-only / non-routable tools have nothing to persist (they only
      // ever offer This computer).
      if (!key) return;
      const previous = toolValue;
      setLocation(tool, location); // optimistic
      setNetworkToolRunLocation(key, location).catch((err: unknown) => {
        setLocation(tool, previous); // roll back on failure
        toast.failure({ title: "Couldn't change run location", reason: err });
      });
    },
    [info?.backendKey, tool, toolValue, setLocation, tabOwned, tabId, setTabLocation]
  );

  if (!info) return null;

  const reason = info.agentAllowed ? undefined : info.agentUnavailableReason;

  return (
    <div className="network-panel__runon" title={reason}>
      <span className="network-panel__runon-label">Run on</span>
      <RunLocationSelect
        value={value}
        agents={agents}
        onChange={handleChange}
        agentAllowed={info.agentAllowed}
        aria-label={`Run ${NETWORK_TOOL_TAB_LABEL[tool]} on`}
        data-testid={`network-runloc-${tool}`}
      />
      {tabOwned && (
        <span className="network-panel__runon-hint" data-testid={`network-runloc-tab-only-${tool}`}>
          This tab only
        </span>
      )}
      {reason && (
        <span className="network-panel__runon-hint" data-testid={`network-runloc-reason-${tool}`}>
          {reason}
        </span>
      )}
      {agentState && agentState.state !== "connected" && (
        <span
          className="network-panel__runon-offline"
          data-testid={`network-runloc-offline-${tool}`}
        >
          <span className="network-panel__runon-hint" role="status">
            {agentState.state === "disconnected"
              ? `${agentState.name} is not connected`
              : `Connecting to ${agentState.name}…`}
          </span>
          {agentState.state === "disconnected" && (
            <Button
              size="sm"
              variant="secondary"
              icon={<PlugZap size={ICON_SIZE.sm} />}
              onClick={() => void connectAgent(agentState.agentId)}
              data-testid={`network-runloc-connect-${tool}`}
            >
              Connect agent
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
