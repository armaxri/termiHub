/**
 * The real `LargePasteDialog` (#6748), open on the paste named by `?kind=`
 * (`multi-line` default, `large`, `broadcast`), in the theme named by `?theme=`
 * (`dark` default, `light`). Audited by tests/visual/largePaste.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { LargePasteDialog } from "../../../app/src/components/Terminal/LargePasteDialog";
import type { PasteConfirmDetails } from "../../../app/src/components/Terminal/pasteSafety";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");

/** A router config excerpt with a `reload` line: the paste the dialog guards. */
const CONFIG = [
  "interface GigabitEthernet0/1",
  " description uplink to core-switch-2 (rack B4, patch panel 12, port 7)",
  " ip address 10.20.30.1 255.255.255.0",
  " no shutdown",
  "exit",
  "router ospf 1",
  " network 10.20.30.0 0.0.0.255 area 0",
  "exit",
  "write memory",
  "reload",
  "y",
  "",
].join("\n");

const kind = params.get("kind");
const details: PasteConfirmDetails =
  kind === "large"
    ? { kind: "large", text: CONFIG.repeat(120), targetName: "router-1" }
    : kind === "broadcast"
      ? { kind: "broadcast", text: CONFIG, targetName: "router-1" }
      : { kind: "multi-line", text: CONFIG, targetName: "router-1" };

const noop = () => {};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <LargePasteDialog
        open
        charCount={details.text.length}
        broadcastTargetCount={details.kind === "broadcast" ? 4 : undefined}
        details={details}
        onConfirm={noop}
        onConfirmOneLine={noop}
        onDisableMultiLineWarning={noop}
        onCancel={noop}
      />
    </TooltipProvider>
  </React.StrictMode>
);
