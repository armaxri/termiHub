import { Fragment, useCallback, useEffect } from "react";

import { useAppStore } from "@/store/appStore";
import type { NetworkDiagnosticMeta } from "@/types/terminal";
import "./NetworkTools.css";
import { PortScannerPanel } from "./PortScannerPanel";
import { PingPanel } from "./PingPanel";
import { PingSweepPanel } from "./PingSweepPanel";
import { DnsLookupPanel } from "./DnsLookupPanel";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { TraceroutePanel } from "./TraceroutePanel";
import { WolPanel } from "./WolPanel";
import { OpenPortsPanel } from "./OpenPortsPanel";
import { NetworkToolRunLocation } from "./NetworkToolRunLocation";
import { NETWORK_TOOL_LOCATION } from "./networkToolLocation";
import { NetworkToolTabContext } from "./networkToolTab";

interface NetworkDiagnosticPanelProps {
  /** The tab the panel renders in; a run retitles it (#6832). */
  tabId?: string;
  meta: NetworkDiagnosticMeta;
  isVisible: boolean;
}

/** Render the tool panel for a diagnostic tab. */
function renderTool(meta: NetworkDiagnosticMeta) {
  switch (meta.tool) {
    case "port-scanner":
      return <PortScannerPanel prefillHost={meta.prefillHost} />;
    case "ping":
      return <PingPanel prefillHost={meta.prefillHost} />;
    case "ping-sweep":
      return <PingSweepPanel prefillHost={meta.prefillHost} />;
    case "dns-lookup":
      return <DnsLookupPanel prefillHost={meta.prefillHost} />;
    case "http-monitor":
      return <HttpMonitorPanel />;
    case "traceroute":
      return <TraceroutePanel prefillHost={meta.prefillHost} />;
    case "wol":
      return <WolPanel />;
    case "open-ports":
      return <OpenPortsPanel />;
    default:
      return (
        <div className="network-panel__error">
          Unknown tool: {(meta as NetworkDiagnosticMeta).tool}
        </div>
      );
  }
}

/**
 * Router component: renders the correct diagnostic panel based on `meta.tool`,
 * topped by the per-tool "Run on" selector (#2191).
 */
export function NetworkDiagnosticPanel({ tabId, meta, isVisible }: NetworkDiagnosticPanelProps) {
  const setEdited = useAppStore((s) => s.setNetworkToolEdited);

  // A hidden tab's form unmounts and loses its input (#6832), so it is no
  // longer edited once it is hidden or closed.
  useEffect(() => {
    if (!tabId || !isVisible) return;
    return () => setEdited(tabId, false);
  }, [tabId, isVisible, setEdited]);

  // Any typing in the form marks the tab edited: a quick action then opens a
  // new tab rather than taking this one over (#6832).
  const handleInput = useCallback(() => {
    if (tabId) setEdited(tabId, true);
  }, [tabId, setEdited]);

  if (!isVisible) return null;

  return (
    <NetworkToolTabContext.Provider value={tabId ?? null}>
      <div
        className="network-diagnostic"
        data-testid={`network-diagnostic-${meta.tool}`}
        onInput={handleInput}
        onChange={handleInput}
      >
        {/* An HTTP monitor chooses its machine per monitor (F-009). */}
        {!NETWORK_TOOL_LOCATION[meta.tool]?.perItem && (
          <div className="network-diagnostic__runbar">
            <NetworkToolRunLocation tool={meta.tool} />
          </div>
        )}
        {/* A reused idle tab gets a new prefill: remount so the form takes it. */}
        <Fragment key={meta.prefillHost ?? ""}>{renderTool(meta)}</Fragment>
      </div>
    </NetworkToolTabContext.Provider>
  );
}
