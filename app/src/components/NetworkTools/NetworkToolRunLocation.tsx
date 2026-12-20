import { useCallback } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { PaneNotice, Spinner, toast } from "@/components/ui";
import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { NETWORK_TOOL_TAB_LABEL } from "@/utils/networkToolTabTitle";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useAppStore } from "@/store/appStore";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useRunLocationStore } from "@/store/runLocationStore";
import { setNetworkToolRunLocation } from "@/services/networkApi";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import type { NetworkTool } from "@/types/terminal";
import { NETWORK_TOOL_LOCATION } from "./networkToolLocation";
import { useRunLocationReady } from "./useRunLocationReady";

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
 * agent** as the primary action, and the panel's Start is unavailable until it
 * is (#8337, {@link useRunLocationReady}): a run that cannot work is never
 * offered.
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
  // The one "can it run here" check (#8337), shared with every panel's Start.
  const { block } = useRunLocationReady(tool, value);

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

  const toolName = NETWORK_TOOL_TAB_LABEL[tool];

  // Two separate statements (#7090): the first line is the choice and its
  // scope ("This tab only"); the agent's state is a status line of its own,
  // never one run-on sentence with the scope hint.
  return (
    <div className="network-panel__runon" title={reason}>
      <div className="network-panel__runon-row">
        <span className="network-panel__runon-label">{t("networkTool.runOn.label")}</span>
        <RunLocationSelect
          value={value}
          agents={agents}
          onChange={handleChange}
          agentAllowed={info.agentAllowed}
          aria-label={tf("networkTool.runOn.selectName", { tool: toolName })}
          data-testid={`network-runloc-${tool}`}
        />
        {tabOwned && (
          <span
            className="network-panel__runon-scope"
            data-testid={`network-runloc-tab-only-${tool}`}
          >
            {t("networkTool.runOn.tabOnly")}
          </span>
        )}
        {reason && (
          <span className="network-panel__runon-hint" data-testid={`network-runloc-reason-${tool}`}>
            {reason}
          </span>
        )}
      </div>
      {block && (
        <PaneNotice
          placement="inline"
          // One tone and one glyph (#8337): an offline agent is a warning, the
          // triangle on amber; a connecting one is busy, the spinner on neutral.
          tone={block.state === "disconnected" ? "warning" : "neutral"}
          iconTone={block.state === "disconnected" ? "warning" : "accent"}
          icon={
            block.state === "disconnected" ? (
              <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} data-icon="warning" />
            ) : (
              <Spinner size="sm" label={null} />
            )
          }
          heading={
            <span role="status" data-testid={`network-runloc-offline-status-${tool}`}>
              {block.heading}
            </span>
          }
          subheading={<span id={block.reasonId}>{block.reason}</span>}
          actions={
            block.state === "disconnected" ? (
              // The way forward is the primary action (#8337): Start waits on it.
              <Button
                size="sm"
                variant="primary"
                icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} />}
                onClick={() => void connectAgent(block.agentId)}
                data-testid={`network-runloc-connect-${tool}`}
              >
                {t("service.next.connectAgent")}
              </Button>
            ) : undefined
          }
          data-testid={`network-runloc-offline-${tool}`}
          variant={block.state}
        />
      )}
    </div>
  );
}
