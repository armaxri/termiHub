/**
 * The real `SpawnPicker` (#6996), open on the host named by `?state=`, in the
 * theme named by `?theme=` (`dark` default, `light`):
 *
 * - `windows` (default): PowerShell 7, Git Bash, Command Prompt and Nushell,
 *   Git Bash chosen in Settings ▸ Default shell, Docker running.
 * - `stopped`: Zsh and Fish, Docker and Podman installed but not running.
 * - `containers-only`: no local shell, Docker running, Podman stopped.
 * - `empty`: nothing at all.
 *
 * Audited by tests/visual/spawnPicker.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { SpawnPicker } from "../../../app/src/components/Spawn/SpawnPicker";
import type { SpawnOptions } from "../../../app/src/services/api";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");

const NONE: SpawnOptions = {
  shells: [],
  wslDistros: [],
  dockerAvailable: false,
  dockerInstalled: false,
  dockerImages: [],
  podmanAvailable: false,
  podmanInstalled: false,
  podmanImages: [],
};

/** Each host state, with the default shells the app would pass in. */
const STATES: Record<
  string,
  { options: SpawnOptions; defaultShell?: string; platformDefaultShell: string }
> = {
  windows: {
    options: {
      ...NONE,
      shells: ["pwsh", "gitbash", "cmd", "nushell"],
      dockerAvailable: true,
      dockerInstalled: true,
      dockerImages: ["alpine:3.20"],
    },
    defaultShell: "gitbash",
    platformDefaultShell: "pwsh",
  },
  stopped: {
    options: { ...NONE, shells: ["zsh", "fish"], dockerInstalled: true, podmanInstalled: true },
    platformDefaultShell: "zsh",
  },
  "containers-only": {
    options: { ...NONE, dockerAvailable: true, dockerInstalled: true, podmanInstalled: true },
    platformDefaultShell: "bash",
  },
  empty: { options: NONE, platformDefaultShell: "bash" },
};

const state = STATES[params.get("state") ?? "windows"] ?? STATES.windows;

mockWindows("main");
mockIPC((cmd) => (cmd === "list_spawn_options" ? state.options : null));

const noop = () => {};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <SpawnPicker
        open
        location="/Users/someone/projects/termihub"
        defaultShell={state.defaultShell}
        platformDefaultShell={state.platformDefaultShell}
        onConfirm={noop}
        onCancel={noop}
      />
    </TooltipProvider>
  </React.StrictMode>
);
