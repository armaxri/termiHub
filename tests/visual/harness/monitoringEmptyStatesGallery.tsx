/**
 * The monitoring dialogs' near-empty states (#8343), from the real components:
 * `?surface=processes` opens View processes on a host that reports no
 * processes, `process-list` on a busy host with an idle memory hog (#9208),
 * `history` opens View history with one reading per metric.
 * `?theme=` is `dark` (default) or `light`.
 * Audited by tests/visual/monitoringEmptyStates.spec.ts.
 */

import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { ProcessTablePanel } from "../../../app/src/components/StatusBar/ProcessTablePanel";
import { MonitoringHistoryPanel } from "../../../app/src/components/StatusBar/MonitoringHistoryPanel";
import { emptyMonitorHistories } from "../../../app/src/store/useMonitorHistory";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const surface = params.get("surface") ?? "processes";

/** A busy host for `?surface=process-list` (#9208): 60 small busy workers and
 * one idle memory hog, ranked and filtered the way the host does it. */
const BUSY_HOST = [
  ...Array.from({ length: 60 }, (_, i) => ({
    pid: 2000 + i,
    name: i % 3 === 0 ? `node-worker-${i}` : `cc1plus-${i}`,
    user: i % 2 === 0 ? "build" : "alice",
    cpuPercent: 80 - i,
    memoryPercent: 0.4,
    memoryKb: null,
  })),
  {
    pid: 4242,
    name: "java",
    user: "svc",
    cpuPercent: 0,
    memoryPercent: 61.5,
    memoryKb: null,
  },
];

function listBusyHost(query?: { sortBy?: string; filter?: string }) {
  const sortBy = query?.sortBy === "memory" ? "memory" : "cpu";
  const needle = query?.filter?.toLowerCase();
  const rows = needle
    ? BUSY_HOST.filter(
        (p) => p.name.toLowerCase().includes(needle) || p.user.toLowerCase().includes(needle)
      )
    : BUSY_HOST;
  const key = (p: (typeof BUSY_HOST)[number]) =>
    sortBy === "memory" ? p.memoryPercent : p.cpuPercent;
  return {
    processes: [...rows].sort((a, b) => key(b) - key(a)).slice(0, 50),
    rankedBy: sortBy,
    limit: 50,
    queryApplied: true,
    cpuIsAverage: false,
  };
}

mockWindows("main");
mockIPC((cmd, args) => {
  if (cmd === "list_processes") {
    if (surface === "process-list") {
      return listBusyHost((args as { query?: { sortBy?: string; filter?: string } }).query);
    }
    return { processes: [], rankedBy: "cpu", limit: 50, queryApplied: true, cpuIsAverage: false };
  }
  return null;
});
const noop = (): void => {};

/** One reading per metric: rate metrics prime a sample late, so theirs is a gap first. */
const ONE_READING = {
  ...emptyMonitorHistories(),
  cpu: [null, 37],
  memory: [null, 62],
  disk: [null, 48],
  netRx: [null, 20480],
  netTx: [null, 4096],
};

function Gallery() {
  if (surface === "history")
    return (
      <MonitoringHistoryPanel
        open
        onOpenChange={noop}
        host="build.example.com"
        histories={ONE_READING}
      />
    );
  return (
    <ProcessTablePanel
      open
      onOpenChange={noop}
      host="build.example.com"
      sessionId="visual-session"
      connectionType="ssh"
    />
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Gallery />
  </TooltipProvider>
);
