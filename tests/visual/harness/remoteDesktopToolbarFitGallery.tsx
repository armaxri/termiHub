/**
 * The remote-desktop toolbar at the minimum window (#6938): the real
 * `RemoteDesktopToolbar`, revealed, in a surface as wide as a remote-desktop
 * tab at 800x600 with the sidebar open, once per combination of keyboard
 * state, ⌘ mapping (with its Send Windows key action), Files button, monitor
 * selector, view-only and a long host name. `?theme=light` switches the theme,
 * `?width=` the surface width. Audited by tests/visual/remoteDesktopToolbarFit.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/RemoteDesktop/RemoteDesktopTab.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import {
  RemoteDesktopToolbar,
  type FilesButtonState,
} from "../../../app/src/components/RemoteDesktop/RemoteDesktopToolbar";
import type { CommandKeyMode } from "../../../app/src/components/RemoteDesktop/keyboardInput";
import type { MonitorRect } from "../../../app/src/types/remoteDesktop";

mockWindows("main");
mockIPC(() => null);

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
/** A remote-desktop tab's width at 800x600 with the sidebar open. */
const SURFACE_WIDTH = Number(params.get("width") ?? 488);
const noop = () => {};

const TWO_MONITORS: MonitorRect[] = [
  { x: 0, y: 0, width: 1280, height: 720, primary: true, scale: 1 },
  { x: 1280, y: 0, width: 1280, height: 720, primary: false, scale: 1 },
];

/** One toolbar combination. */
interface Combo {
  captured: boolean;
  commandKey: CommandKeyMode | null;
  files: FilesButtonState;
  monitors: boolean;
  viewOnly: boolean;
  host: string;
}

const HOST = "desk.example";
const LONG_HOST = "build-server-frankfurt-01.corp.example.com";

/** Every combination the toolbar must fit (#6938). */
function combos(): Combo[] {
  const all: Combo[] = [];
  for (const captured of [false, true]) {
    for (const commandKey of [null, "ctrl", "meta"] as const) {
      for (const files of ["hidden", "warning"] as const) {
        for (const monitors of [false, true]) {
          all.push({ captured, commandKey, files, monitors, viewOnly: false, host: HOST });
        }
      }
    }
  }
  for (const files of ["hidden", "disabled"] as const) {
    for (const monitors of [false, true]) {
      all.push({ captured: false, commandKey: null, files, monitors, viewOnly: true, host: HOST });
    }
  }
  // The widest: a long host name with every control.
  all.push({
    captured: true,
    commandKey: "ctrl",
    files: "warning",
    monitors: true,
    viewOnly: false,
    host: LONG_HOST,
  });
  return all;
}

/** A stable test id for a combination. */
function comboId(c: Combo): string {
  return [
    c.viewOnly ? "viewonly" : c.captured ? "captured" : "released",
    `cmd-${c.commandKey ?? "none"}`,
    `files-${c.files}`,
    c.monitors ? "monitors" : "one",
    c.host === LONG_HOST ? "longhost" : "",
  ]
    .filter(Boolean)
    .join("_");
}

/** One revealed toolbar in a tab-wide strip. */
function Strip({ combo }: { combo: Combo }) {
  const [viewport, setViewport] = React.useState<number | null>(0);
  return (
    <div
      className="rd-surface"
      data-testid={`rd-fit-${comboId(combo)}`}
      style={{ height: 52, width: SURFACE_WIDTH, marginBottom: 4 }}
    >
      <RemoteDesktopToolbar
        host={combo.host}
        protocol="rdp"
        resolution={{ width: combo.monitors ? 2560 : 1920, height: 1080 }}
        viewOnly={combo.viewOnly}
        scaleMode="fit"
        nextScaleMode="pixel"
        captured={combo.captured}
        revealed
        commandKey={combo.commandKey}
        onSendWindowsKey={noop}
        onSendCtrlAltDel={noop}
        onToggleClipboard={noop}
        onCycleScaleMode={noop}
        onToggleFullscreen={noop}
        onDisconnect={noop}
        monitors={combo.monitors ? TWO_MONITORS : []}
        viewport={viewport}
        onCycleViewport={() => setViewport((v) => (v === null ? 0 : v === 0 ? 1 : null))}
        filesButton={combo.files}
        filesTitle={combo.files === "disabled" ? "No file route to this host" : "Files"}
        onToggleFiles={noop}
      />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider delayDuration={0}>
      <div data-testid="rd-fit-gallery" style={{ width: SURFACE_WIDTH }}>
        {combos().map((c) => (
          <Strip key={comboId(c)} combo={c} />
        ))}
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
