/**
 * Gallery of the one bar (#8079): every surface that draws the shared
 * `ui/Progress`, with low values (0–15%) where a track you cannot see reads as
 * "no bar". `?surface=` picks the surface: `monitoring` (the host menu's usage
 * rows and per-core bars, on the popover surface), `transfers` (Transfers rows,
 * wide and compact) or `xserver` (the X server setup dialog mid-download).
 * `?theme=` names any built-in theme (`dark` default). Screenshotted and
 * contrast-checked by tests/visual/bars.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/StatusBar/StatusBar.css";
import "../../../app/src/components/TransferQueue/TransferQueue.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { MonitoringMetricRows } from "../../../app/src/components/StatusBar/MonitoringMetricRows";
import { PerCoreCpuBars } from "../../../app/src/components/StatusBar/PerCoreCpuBars";
import type { MetricBlock } from "../../../app/src/components/StatusBar/monitoringHistoryModel";
import { TransferEntryRow } from "../../../app/src/components/TransferQueue/TransferEntry";
import { XServerSetupContent } from "../../../app/src/components/OpenConnections/XServerSetupContent";
import type { TransferEntry } from "../../../app/src/types/transfer";

const THEMES = [
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
];
const params = new URLSearchParams(location.search);
const requested = params.get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);
const surface = params.get("surface") ?? "monitoring";

const percent = (key: MetricBlock["key"], label: string, value: number): MetricBlock => ({
  key,
  label,
  unit: "percent",
  values: [value],
  min: 0,
  max: 100,
  hasData: true,
});

/** The review's case (Disk at 11%) beside an idle, a warning and a critical reading. */
const BLOCKS: MetricBlock[] = [
  percent("cpu", "CPU", 3),
  percent("memory", "Memory", 75),
  percent("disk", "Disk", 11),
  percent("swap", "Swap", 93),
];
const CORES = [0, 2, 6, 11, 15, 40, 75, 95];

const STAMP = 1_790_000_000_000;
const transfer = (
  id: string,
  name: string,
  state: TransferEntry["state"],
  pct: number
): TransferEntry => ({
  id,
  sessionId: "visual-sftp-1",
  direction: "download",
  name,
  path: `/srv/data/${name}`,
  state,
  transferred: pct * 10_000,
  totalBytes: 1_000_000,
  percent: pct,
  speedBytesPerSec: state === "active" ? 512_000 : null,
  etaSeconds: state === "active" ? 18 : null,
  error: state === "failed" ? "Connection reset by peer" : undefined,
  updatedAt: STAMP,
});
const TRANSFERS: TransferEntry[] = [
  transfer("t-queued", "queued.iso", "queued", 0),
  transfer("t-active", "backup.tar.gz", "active", 11),
  transfer("t-paused", "logs.zip", "paused", 6),
  transfer("t-failed", "dump.sql", "failed", 15),
  transfer("t-done", "report.pdf", "completed", 100),
];
const noop = () => {};

function Monitoring() {
  return (
    <figure className="bg-cell" data-testid="bars-monitoring">
      <div className="monitoring-menu bg-popover">
        <MonitoringMetricRows blocks={BLOCKS} />
        <PerCoreCpuBars values={CORES} />
      </div>
    </figure>
  );
}

function Transfers() {
  return (
    <figure className="bg-cell" data-testid="bars-transfers">
      <div className="transfer-queue bg-panel" style={{ width: 900 }}>
        <div className="transfer-queue__list">
          {TRANSFERS.map((entry) => (
            <TransferEntryRow
              key={entry.id}
              entry={entry}
              onPause={noop}
              onResume={noop}
              onCancel={noop}
              onRetry={noop}
              onRemove={noop}
            />
          ))}
        </div>
      </div>
      <div className="bg-compact-transfers bg-sidebar" style={{ width: 300 }}>
        {TRANSFERS.map((entry) => (
          <TransferEntryRow
            key={entry.id}
            entry={entry}
            compact
            onPause={noop}
            onResume={noop}
            onCancel={noop}
            onRetry={noop}
            onRemove={noop}
          />
        ))}
      </div>
    </figure>
  );
}

function XServer() {
  return (
    <XServerSetupContent
      open
      onOpenChange={noop}
      testIdPrefix="x-server-setup"
      phase="provisioning"
      progress={{ step: "download", message: "Downloading VcXsrv…", progress: 0.11 }}
      error={null}
      consent={null}
      onEnable={noop}
      onNotNow={noop}
      onRetry={noop}
      onInstallDependency={() => Promise.resolve()}
      onGuideTerminalInstall={noop}
      onClose={noop}
    />
  );
}

const GALLERY_CSS = `
  body { font-family: var(--font-family); color: var(--text-primary); background: var(--bg-primary); }
  .bg { display: flex; flex-direction: column; gap: 20px; padding: 20px; width: max-content; background: var(--bg-primary); }
  .bg-cell { margin: 0; display: flex; gap: 20px; align-items: flex-start; }
  .bg-popover { width: 280px; padding: var(--spacing-xs) 0; background: var(--bg-dropdown); border: 1px solid var(--border-primary); border-radius: var(--radius-md); box-shadow: var(--shadow-overlay); }
  .bg-panel { background: var(--bg-primary); }
  .bg-panel .transfer-queue__list { max-height: none; }
  .bg-sidebar { background: var(--sidebar-bg); max-height: none; }
  .bg-compact-transfers { display: flex; flex-direction: column; gap: var(--spacing-xs); padding: var(--spacing-xs) var(--spacing-sm); }
`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <style>{GALLERY_CSS}</style>
    <TooltipProvider>
      <div className="bg" data-testid="bars-gallery" data-theme={theme}>
        {surface === "transfers" ? (
          <Transfers />
        ) : surface === "xserver" ? (
          <XServer />
        ) : (
          <Monitoring />
        )}
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
