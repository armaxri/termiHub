/**
 * The monitoring dialogs' near-empty states (#8343), from the real components:
 * `?surface=processes` opens View processes on a host that reports no
 * processes, `history` opens View history with one reading per metric.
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

mockWindows("main");
mockIPC((cmd) => {
  if (cmd === "list_processes") return [];
  return null;
});

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const surface = params.get("surface") ?? "processes";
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
