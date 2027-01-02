/**
 * The real `LargePasteDialog` (#6748), open on the paste named by `?kind=`
 * (`multi-line` default, `large`, `broadcast`, and the single-line broadcast
 * pastes `broadcast-control` and `broadcast-large`, #9115, and `control-low`,
 * a config with control characters on lines 9 and 11, #10230), in the theme named
 * by `?theme=` (`dark` default, `light`). Audited by tests/visual/largePaste.spec.ts.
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

/** One line with an ESC sequence that would end a bracketed paste early. */
const CONTROL_LINE = "show running-config\x1b[201~reload";

/** The config with an ESC sequence on line 9 and a ^C on line 11 (#10230). */
const CONFIG_CONTROL_LOW = CONFIG.replace("write memory", "write memory\x1b[201~").replace(
  /\ny\n$/,
  "\ny\x03\n"
);

const kind = params.get("kind");
const details: PasteConfirmDetails =
  kind === "large"
    ? { kind: "large", text: CONFIG.repeat(120), targetName: "router-1" }
    : kind === "broadcast"
      ? { kind: "broadcast", text: CONFIG, targetName: "router-1" }
      : kind === "broadcast-control"
        ? { kind: "control-chars", text: CONTROL_LINE, targetName: "router-1" }
        : kind === "broadcast-large"
          ? { kind: "large", text: "A".repeat(6000), targetName: "router-1" }
          : kind === "control-low"
            ? { kind: "control-chars", text: CONFIG_CONTROL_LOW, targetName: "router-1" }
            : { kind: "multi-line", text: CONFIG, targetName: "router-1" };
const broadcasting = kind === "broadcast" || kind?.startsWith("broadcast-") === true;

const noop = () => {};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <LargePasteDialog
        open
        charCount={details.text.length}
        broadcastTargetCount={broadcasting ? 4 : undefined}
        details={details}
        onConfirm={noop}
        onConfirmOneLine={noop}
        onConfirmWithoutControlChars={noop}
        onDisableMultiLineWarning={noop}
        onCancel={noop}
      />
    </TooltipProvider>
  </React.StrictMode>
);
