/**
 * The real crash screens (#7018), each caught from a child that throws while
 * rendering: `?kind=root` (default) is the app's root boundary (`page` size),
 * `kind=root-loop` the same after a crash on the previous load too, so it
 * says "This keeps failing" and offers "Reload without reopening tabs"
 * (#9371), `kind=panel` a split-view panel boundary beside a healthy panel
 * (`region` size), and `kind=dialog` the dialog layer's boundary over a
 * healthy window (`dialog` size, #9380). `?theme=` is `dark` (default) or
 * `light`. The backend is mocked for the root screen's Export diagnostics
 * (#10270): the review lists a made-up bundle, the save dialog answers
 * {@link SAVED_ZIP}, and Show in folder records the folder it opens in
 * `window.__revealedFolders`. Audited by tests/visual/crashScreens.spec.ts.
 */

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { ErrorBoundary, TooltipProvider } from "../../../app/src/components/ui";
import { renderRootCrash } from "../../../app/src/components/CrashScreens/RootCrashScreen";
import { DialogLayerErrorBoundary } from "../../../app/src/components/CrashScreens/DialogLayerErrorBoundary";
import { PanelErrorBoundary } from "../../../app/src/components/SplitView/PanelErrorBoundary";
import {
  ROOT_CRASH_RELOAD_KEY,
  type RootCrashReload,
} from "../../../app/src/utils/rootCrashReload";

/** Where the mocked save dialog writes the diagnostics zip. */
const SAVED_ZIP = "C:\\Users\\visual\\Downloads\\termihub-diagnostics-2027-01-02.zip";

/** The mocked backend's answers, by command. */
const ANSWERS: Record<string, unknown> = {
  preview_diagnostics_bundle: [
    { name: "README.txt", size: 812, description: "What this bundle contains" },
    { name: "system-info.txt", size: 268, description: "App version, build and platform" },
    { name: "logs/termihub.log", size: 48_213, description: "Application log" },
    { name: "logs/termihub.1.log", size: 5_242_880, description: "Application log" },
  ],
  preview_diagnostics_entry: "2027-01-02T09:30:00Z INFO termihub: started",
  "plugin:dialog|save": SAVED_ZIP,
  export_diagnostics_bundle: { path: SAVED_ZIP, fileCount: 4 },
};

const revealed: string[] = [];
(window as unknown as { __revealedFolders: string[] }).__revealedFolders = revealed;
mockWindows("main");
mockIPC((cmd, args) => {
  if (cmd === "local_open_folder") {
    revealed.push((args as { path: string }).path);
    return null;
  }
  return ANSWERS[cmd] ?? null;
});

const params = new URLSearchParams(location.search);
const kind = params.get("kind") ?? "root";
applyTheme(params.get("theme") === "light" ? "light" : "dark");

// The previous load crashed too and was reloaded from the crash screen: this
// crash is the second in a row, so the root screen says it keeps failing.
const previousLoad: RootCrashReload = { crashes: 1, skipRestore: false };
if (kind === "root-loop") {
  sessionStorage.setItem(ROOT_CRASH_RELOAD_KEY, JSON.stringify(previousLoad));
} else {
  sessionStorage.removeItem(ROOT_CRASH_RELOAD_KEY);
}

/** A view that always throws, with a realistic message and stack. */
function Crashing(): React.ReactElement {
  const error = new TypeError("Cannot read properties of undefined (reading 'sessionId')");
  error.stack = [
    `TypeError: ${error.message}`,
    "    at TerminalToolbar (app/src/components/Terminal/TerminalToolbar.tsx:142:31)",
    "    at renderWithHooks (react-dom.development.js:15486:18)",
    "    at mountIndeterminateComponent (react-dom.development.js:20103:13)",
  ].join("\n");
  throw error;
}

const GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  height: "100%",
  gap: "var(--spacing-xxs)",
  background: "var(--border-primary)",
};
const PANEL: React.CSSProperties = { background: "var(--bg-primary)", minWidth: 0, minHeight: 0 };

function Gallery(): React.ReactElement {
  if (kind === "dialog") {
    return (
      <TooltipProvider>
        <div style={{ ...PANEL, height: "100%" }} data-testid="healthy-panel" />
        <DialogLayerErrorBoundary>
          <Crashing />
        </DialogLayerErrorBoundary>
      </TooltipProvider>
    );
  }
  if (kind === "panel") {
    return (
      <TooltipProvider>
        <div style={GRID}>
          <div style={PANEL} data-testid="healthy-panel" />
          <div style={PANEL}>
            <PanelErrorBoundary label="panel visual" tabTitle="prod-db">
              <Crashing />
            </PanelErrorBoundary>
          </div>
        </div>
      </TooltipProvider>
    );
  }
  return (
    <ErrorBoundary fallback={renderRootCrash}>
      <Crashing />
    </ErrorBoundary>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Gallery />
  </React.StrictMode>
);
