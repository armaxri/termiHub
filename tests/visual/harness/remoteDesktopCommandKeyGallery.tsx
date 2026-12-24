/**
 * The ⌘ Command key mapping of remote desktops (#6930): the real
 * `RemoteDesktopToolbar` with the keyboard captured, once with ⌘ sent as Ctrl
 * (hint "⌘ = Ctrl" and the Send Windows key action) and once with ⌘ sent as
 * the Windows key, above the real `KeyboardSettings` panel that holds the
 * setting. The panel shows the setting only on macOS, so the spec runs with a
 * Mac user agent. `?theme=light` switches the theme. Audited by
 * tests/visual/remoteDesktopCommandKey.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/RemoteDesktop/RemoteDesktopTab.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { RemoteDesktopToolbar } from "../../../app/src/components/RemoteDesktop/RemoteDesktopToolbar";
import { KeyboardSettings } from "../../../app/src/components/Settings/KeyboardSettings";
import type { CommandKeyMode } from "../../../app/src/components/RemoteDesktop/keyboardInput";

mockWindows("main");
mockIPC(() => null);

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const noop = () => {};

/** A captured toolbar in a desktop-sized strip, revealed without hover. */
function Toolbar({ commandKey }: { commandKey: CommandKeyMode }) {
  return (
    <div
      className="rd-surface"
      data-testid={`rd-command-key-${commandKey}`}
      style={{ height: 52, width: 900 }}
    >
      <RemoteDesktopToolbar
        host="win-desk"
        protocol="rdp"
        resolution={{ width: 1920, height: 1080 }}
        viewOnly={false}
        scaleMode="fit"
        captured
        revealed
        commandKey={commandKey}
        onSendWindowsKey={noop}
        onSendCtrlAltDel={noop}
        onToggleClipboard={noop}
        onScaleModeChange={noop}
        onToggleFullscreen={noop}
        onDisconnect={noop}
      />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider delayDuration={0}>
      <Toolbar commandKey="ctrl" />
      <Toolbar commandKey="meta" />
      <div data-testid="rd-command-key-settings" style={{ width: 760, padding: 16 }}>
        <KeyboardSettings />
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
