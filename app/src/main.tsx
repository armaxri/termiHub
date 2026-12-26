// MUST be first: sanitises an invalid `navigator.language` (e.g. `"C"` on a
// POSIX-locale Linux host) before any module reads it at evaluation time —
// notably `uplot`, whose module-scope `new Intl.NumberFormat(navigator.language)`
// would otherwise crash the whole bundle before React mounts (#2646).
import "./utils/ensureValidLocale";
// Before any module that creates a `<style>` element at evaluation time (sonner
// does): stamp script-created `<style>` elements with the page's CSP nonce, so
// the shipped `style-src` needs no 'unsafe-inline' (#3115).
import "./security/installStyleNonce";
// Before any zod schema parses: stop zod probing `new Function`, which the CSP
// refuses and reports as a violation (#3627).
import "./security/zodJitless";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/global.css";
import { installCspViolationReporter } from "./security/cspViolationReporter";
import { installGlobalErrorHandlers } from "./utils/globalErrorHandlers";
import { carriedRootCrashReload } from "./utils/rootCrashReload";
import { clock } from "@/utils/clock";
import { applyTheme } from "@/themes/engine";
import { earlyThemeSetting, readBootTheme } from "@/themes/bootTheme";

// Apply the startup theme (System or a built-in theme) before React renders,
// so a light theme never shows the dark defaults of variables.css first. The
// settings-driven apply at startup follows with the same result (#7229).
const earlyTheme = earlyThemeSetting(readBootTheme());
if (earlyTheme) applyTheme(earlyTheme);

// Surface any Content-Security-Policy violation (LogViewer + a bridge-readable
// DOM sink) so a real-build boot/render check can assert the shipped CSP does
// not block anything the app needs (#2059). Inert unless the browser blocks a
// resource; installed before React mounts so early violations are captured.
installCspViolationReporter();

// Route unhandled promise rejections and uncaught errors into the frontend
// ERROR channel (the user-openable LogViewer) so the whole fire-and-forget
// failure class stops vanishing into the unreachable DevTools console. Wired
// before React mounts so early failures are captured.
installGlobalErrorHandlers();

// Take what a reload from the root crash screen left for this load (#9371)
// before React mounts: read once and cleared, so a later crash after a healthy
// load does not count the old one as "in a row".
carriedRootCrashReload();

// Preload the editor's TextMate grammars (Shiki) in the background — but via a
// deferred dynamic import, and only once the app is idle. This keeps
// monaco-editor + Shiki out of the eager entry chunk (they are fetched as a
// separate chunk), so cold start / time-to-interactive no longer pays the
// editor's download+parse+eval cost up front on the common terminal-only path.
// Editors show uncoloured text briefly until the grammars are ready — the same
// behaviour as before, just started after first paint instead of at module eval.
const preloadEditorGrammars = (): void => {
  void import("./utils/monacoCustomLanguages").then((m) => m.registerCustomMonacoLanguages());
};
if (typeof requestIdleCallback === "function") {
  requestIdleCallback(preloadEditorGrammars);
} else {
  // WKWebView on older macOS lacks requestIdleCallback; defer past first paint.
  clock.setTimeout(preloadEditorGrammars, 0);
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
