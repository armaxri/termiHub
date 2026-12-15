/**
 * The real crash screens (#7018), each caught from a child that throws while
 * rendering: `?kind=root` (default) is the app's root boundary, `kind=panel` a
 * split-view panel boundary beside a healthy panel. `?theme=` is `dark`
 * (default) or `light`. Audited by tests/visual/crashScreens.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { ErrorBoundary, TooltipProvider } from "../../../app/src/components/ui";
import { renderRootCrash } from "../../../app/src/components/CrashScreens/RootCrashScreen";
import { PanelErrorBoundary } from "../../../app/src/components/SplitView/PanelErrorBoundary";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");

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
  if (params.get("kind") === "panel") {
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
