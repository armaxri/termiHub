/**
 * The plugin-exit strip of a plugin tab (#4188, #7160), rendered by the real
 * `TerminalPluginExitOverlay` over a terminal-sized slot. `?state=` is
 * `disabled` (default: the host turned the plugin off after repeated crashes,
 * so the strip offers Switch on…) or `restarted` (a crash termiHub restarted
 * from, so the strip offers Restart session). `?theme=` is `dark` (default) or
 * `light`. Audited by tests/visual/pluginDeadEnds.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { TerminalPluginExitOverlay } from "../../../app/src/components/Terminal/TerminalPluginExitOverlay";
import {
  setPluginSandboxTransportForTest,
  type PluginSandboxView,
} from "../../../app/src/store/pluginSandboxBridge";
import type {
  FrameHandler,
  Intent,
  IntentAck,
  SnapshotFrame,
  Subscription,
  Transport,
} from "../../../app/src/services/transport";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const disabled = params.get("state") !== "restarted";

const PLUGIN_ID = "acme-modbus";

/** The `plugin-sandbox` region: the plugin's runner process after its crashes. */
const VIEW: PluginSandboxView = {
  plugins: {
    [PLUGIN_ID]: {
      isolation: "full",
      enforced: [],
      missing: [],
      denials: [],
      process: disabled
        ? {
            state: "disabled",
            sessions: 0,
            crashes: 4,
            maxRestarts: 3,
            autoDisabled: "Switched off after 3 crashes",
          }
        : { state: "running", sessions: 1, crashes: 1, maxRestarts: 3 },
    },
  },
};

/** A transport that serves the fixed `plugin-sandbox` snapshot above. */
class FixedTransport implements Transport {
  async dispatch(intent: Intent): Promise<IntentAck> {
    return { intentId: intent.intentId, status: "accepted", produced: [] };
  }
  async subscribe(region: string, _onFrame: FrameHandler): Promise<Subscription> {
    return {
      snapshot: { kind: "snapshot", region, version: 1, view: VIEW } as SnapshotFrame,
      unsubscribe: () => {},
    };
  }
  async resync(): Promise<SnapshotFrame | null> {
    return null;
  }
}
setPluginSandboxTransportForTest(new FixedTransport());

const SLOT: React.CSSProperties = {
  position: "relative",
  width: 900,
  height: 260,
  overflow: "hidden",
  background: "var(--bg-primary)",
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <div style={SLOT} data-testid="plugin-exit-slot">
        <TerminalPluginExitOverlay
          tabId="tab-plugin"
          exit={{
            pluginId: PLUGIN_ID,
            pluginName: "Acme Modbus Terminal",
            kind: "crashed",
            message: "plugin process exited with signal 11",
          }}
        />
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
