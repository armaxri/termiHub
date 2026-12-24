import { Fragment, useCallback, useState } from "react";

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
import { NetworkFailureNotice } from "./NetworkFailureNotice";
import { NetworkToolRunLocation } from "./NetworkToolRunLocation";
import { NETWORK_TOOL_LOCATION } from "./networkToolLocation";
import { NetworkToolRunLocationContext, NetworkToolTabContext } from "./networkToolTab";
import { NetworkToolRunBarContext } from "./NetworkPanelHeader";

interface NetworkDiagnosticPanelProps {
  /** The tab the panel renders in; a run retitles it (#6832). */
  tabId?: string;
  meta: NetworkDiagnosticMeta;
  /** Whether the tab is shown; a hidden panel stays mounted (#6871). */
  isVisible: boolean;
}

/** Render the tool panel for a diagnostic tab. */
function renderTool(meta: NetworkDiagnosticMeta) {
  switch (meta.tool) {
    case "port-scanner":
      return <PortScannerPanel prefillHost={meta.prefillHost} prefillPorts={meta.prefillPorts} />;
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
        <NetworkFailureNotice
          heading="This tool is not available"
          data-testid="network-unknown-tool"
        >
          <p className="network-error__text">
            Unknown tool: {(meta as NetworkDiagnosticMeta).tool}
          </p>
        </NetworkFailureNotice>
      );
  }
}

/**
 * Router component: renders the correct diagnostic panel based on `meta.tool`,
 * with the "Run on" selector (#2191): the tool's, or the tab's own when it was
 * opened on an agent (#6878). The panel shows it right below its heading
 * (#7089), so every tool tab reads heading, run on, form. While its tab is not shown
 * the panel is hidden, not unmounted (#6871).
 */
export function NetworkDiagnosticPanel({ tabId, meta, isVisible }: NetworkDiagnosticPanelProps) {
  const setEdited = useAppStore((s) => s.setNetworkToolEdited);

  // Any typing in the form marks the tab edited: a quick action then opens a
  // new tab rather than taking this one over (#6832).
  const handleInput = useCallback(() => {
    if (tabId) setEdited(tabId, true);
  }, [tabId, setEdited]);

  // A reused idle tab gets a new prefill: the form remounts to take it. A run
  // also writes its host into the prefill (#8113, so a restart restores it), but
  // that must not remount the form: the remount reset the panel to idle and its
  // unmount stopped the run it had just started (#8151). A quick action only
  // reuses a tab that has never run, so only an un-run tab takes a new key.
  const prefill = `${meta.prefillHost ?? ""}|${meta.prefillPorts ?? ""}`;
  const [formKey, setFormKey] = useState(prefill);
  if (!meta.hasRun && formKey !== prefill) setFormKey(prefill);

  // An HTTP monitor chooses its machine per monitor, so has no run bar.
  const runBar = NETWORK_TOOL_LOCATION[meta.tool]?.perItem ? null : (
    <NetworkToolRunLocation tool={meta.tool} tabId={tabId} tabLocation={meta.runLocation} />
  );

  // A hidden tab stays mounted (#6871): its form, its results and a running
  // tool's event stream survive while another tab is shown.
  return (
    <NetworkToolTabContext.Provider value={tabId ?? null}>
      <div
        className={`network-diagnostic${isVisible ? "" : " network-diagnostic--hidden"}`}
        data-testid={`network-diagnostic-${meta.tool}`}
        onInput={handleInput}
        onChange={handleInput}
      >
        <Fragment key={formKey}>
          {/* A tab opened on an agent runs there (#6878). */}
          <NetworkToolRunLocationContext.Provider value={meta.runLocation}>
            <NetworkToolRunBarContext.Provider value={runBar}>
              {renderTool(meta)}
            </NetworkToolRunBarContext.Provider>
          </NetworkToolRunLocationContext.Provider>
        </Fragment>
      </div>
    </NetworkToolTabContext.Provider>
  );
}
