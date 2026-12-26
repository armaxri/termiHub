import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { availableMonitors, getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  setTerminalRegisterObserver,
  useTerminalRegistry,
} from "@/components/Terminal/TerminalRegistry";
import { toast } from "@/components/ui/Toast/toast";
import { listWindows } from "@/services/api";
import { setNativeDialogStub } from "@/services/nativeDialog";
import { getActiveTab, getComposedLayout, useAppStore } from "@/store/appStore";
import { frontendLog, getFrontendLogHistory } from "@/utils/frontendLog";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";
import { ProjectionRecorder } from "./projectionRecorder";
import { readTerminalOutput, tapTerminalOutput } from "./outputTap";
import { inspectTerminal } from "./terminalInspection";
import {
  loseTerminalWebglContext,
  measureTerminal,
  readTerminalWebglFrame,
} from "./terminalRender";
import { readTerminalCells } from "./terminalCells";
import { pointTerminal } from "./terminalPointer";
import { readWindowGeometry } from "./windowGeometry";
import { ensureJsErrorCapture } from "./jsErrors";
import { isTestBridgeEnabled, getTestBridgePort } from "./testMode";
import { runBridgeWebSocketClient, type BridgeWebSocketClient } from "./wsClient";
import { bridgeRunnerUrl } from "./wsProtocol";
import { errorMessage } from "@/utils/errorMessage";
import type { SerialInputLines } from "@/types/generated/SerialInputLines";
import { clock } from "@/utils/clock";

/**
 * Protocol revision exposed via `window.__termihubTestBridge.version`.
 *
 * v2 (#3720): each window's runner socket carries its window label, and the
 * `closeWindow` / `listWindows` verbs drive the multi-window journeys.
 */
const BRIDGE_VERSION = 2;

/**
 * Delay before a bridge-requested window close fires, so the `closeWindow`
 * response is sent over the socket first. A window with nothing to decide is
 * destroyed at once, which would otherwise race the reply and surface to the
 * runner as "bridge connection closed" rather than `ok`.
 */
const CLOSE_WINDOW_DEFER_MS = 50;

/** A command dispatched in-process; resolves to a {@link BridgeResponse}. */
type BridgeDispatch = (
  command: Parameters<typeof dispatchCommand>[0]
) => ReturnType<typeof dispatchCommand>;

/**
 * The runner WebSocket is scoped to the **page**, not to this component.
 *
 * `TestBridge` renders inside `TerminalView`, which can remount during startup
 * (the layout subtree re-mounts once as the persisted config settles). Tying the
 * socket to the component lifecycle meant a remount ran the effect cleanup —
 * closing the runner's connection — and then opened a fresh one, so a test runner
 * bound to the first connection saw it drop ("bridge connection closed") moments
 * after the app appeared. On a slow WebView2 cold start the socket connects
 * before the layout settles, so the drop is reliable on Windows (issue #1019).
 *
 * Keeping one module-level client for the page's lifetime fixes that: a transient
 * remount no longer touches the socket. `latestDispatch` is swapped to the
 * current mount's dispatch on every (re)mount, so commands always run against the
 * live terminal registry even though the socket itself is created only once.
 */
let runnerClient: BridgeWebSocketClient | undefined;
let latestDispatch: BridgeDispatch | undefined;

// Tap every terminal's raw output stream from the moment this chunk loads
// (#4931), so the flash grades see the bytes painted before the first prompt.
if (isTestBridgeEnabled()) setTerminalRegisterObserver(tapTerminalOutput);

// Record the page's JS errors (unhandled rejections, uncaught errors,
// console.error) from the moment this chunk loads (#5364), so the harness can
// gate a test on the errors it caused. Test-bridge builds only: this module is
// never in a production bundle.
if (isTestBridgeEnabled()) ensureJsErrorCapture();

/**
 * The projection recorder is page-scoped like the runner socket, not per-mount:
 * it holds live per-region subscriptions (Tauri channels + {@link ProjectionClient}
 * caches) that a transient `TerminalView` remount must not tear down. Created
 * lazily on first use so a run that never drives the substrate pays nothing.
 */
let projectionRecorder: ProjectionRecorder | undefined;

function getProjectionRecorder(): ProjectionRecorder {
  projectionRecorder ??= new ProjectionRecorder();
  return projectionRecorder;
}

/**
 * Installs the in-app test bridge on `window` when test mode is active.
 *
 * Must render inside {@link TerminalPortalProvider} so it can read terminal
 * buffers through the registry. When test mode is off this renders nothing and
 * installs nothing, keeping the bridge inert in normal use.
 *
 * The bridge runs in-process, so it drives and introspects the UI identically on
 * every platform — including macOS, where no WKWebView WebDriver exists (ADR-5).
 */
export function TestBridge() {
  const {
    getTerminalContent,
    scrollTerminal,
    getTerminalViewport,
    sendInputToTerminal,
    getTerminalHandles,
  } = useTerminalRegistry();

  useEffect(() => {
    if (!isTestBridgeEnabled()) return;

    const deps: BridgeDeps = {
      root: document,
      readTerminal: (tabId, joinFullWidthRows) => getTerminalContent(tabId, joinFullWidthRows),
      scrollTerminal: (tabId, lines, toBottom) => scrollTerminal(tabId, lines, toBottom),
      getTerminalViewport: (tabId) => getTerminalViewport(tabId),
      inspectTerminal: (tabId) => inspectTerminal(tabId, getTerminalHandles(tabId)?.xterm),
      // Real render-path measurements (#2988): FitAddon proposal, measured cell
      // size, live renderer, painted DOM rows, gutter thumb geometry.
      measureTerminal: (tabId) => {
        const handles = getTerminalHandles(tabId);
        return handles ? measureTerminal(handles) : undefined;
      },
      // xterm's buffer cell model — wide/combining/emoji glyph layout (#3059).
      readTerminalCells: (tabId, contains) => {
        const handles = getTerminalHandles(tabId);
        return handles ? readTerminalCells(handles.xterm, contains) : undefined;
      },
      // Hover / Cmd+click one terminal cell, as links in output need (#8871).
      pointTerminal: (tabId, command) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        const handles = getTerminalHandles(tabId);
        return handles ? pointTerminal(handles.xterm, command) : undefined;
      },
      // The terminal's hidden input textarea, where a real IME composes (#3059).
      getTerminalInputElement: (tabId) => getTerminalHandles(tabId)?.xterm.textarea,
      // Force a real WebGL context loss so the DOM fallback runs (#2988). It
      // mutates renderer state, so re-check test mode at the call site like the
      // other verbs that act past a plain DOM read.
      loseTerminalWebglContext: (tabId) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        const handles = getTerminalHandles(tabId);
        return handles ? loseTerminalWebglContext(handles) : undefined;
      },
      // The WebGL renderer's own pixels, read back in its draw frame (#4970):
      // what macOS window captures cannot see. Read-only.
      readTerminalWebglFrame: (tabId, repaint) => {
        const handles = getTerminalHandles(tabId);
        return handles ? readTerminalWebglFrame(handles, repaint) : undefined;
      },
      // The raw output stream each terminal was handed, and the Log Viewer
      // history (#4931): what the flash and renderer grades assert on.
      readTerminalOutput: (tabId) => readTerminalOutput(tabId),
      readFrontendLog: () =>
        getFrontendLogHistory().map(({ timestampMs, level, target, message }) => ({
          timestampMs: timestampMs ?? 0,
          level,
          target,
          message,
        })),
      // The page's JS error buffer, read with a since-cursor (#5364).
      readJsErrors: (since) => ensureJsErrorCapture().read(since),
      getActiveTabId: () => getActiveTab(useAppStore.getState())?.id ?? undefined,
      // A loading toast has no close button; a covered click dismisses it here.
      dismissToasts: () => toast.dismiss(),
      // Augment the raw store state with the composed layout (#2562): the layout
      // is no longer stored as `rootPanel` / `tabGroups` / `activePanelId` /
      // `activeTabGroupId` fields, but external bridge consumers (the Python
      // system-test harness) still read those paths, so compose them on demand.
      getState: () => {
        const s = useAppStore.getState();
        return { ...s, ...getComposedLayout(s) } as unknown as Record<string, unknown>;
      },
      sendTerminalInput: (tabId, text) => sendInputToTerminal(tabId, text),
      // Drive the real Tauri window so resize-triggered behavior (xterm fit →
      // PTY resize) runs exactly as it does for an interactive window drag.
      resizeWindow: (width, height) => getCurrentWindow().setSize(new LogicalSize(width, height)),
      // Rasterize the live DOM to a PNG data URL. Lazy-imported so html-to-image
      // is a test-mode-only chunk that never weighs down the normal bundle. The
      // DOM path captures layout/theme but not the xterm GPU canvas or native
      // dialogs (terminal text is read via readTerminal instead).
      screenshot: async () => {
        const { toPng } = await import("html-to-image");
        return toPng(document.body, { cacheBust: true });
      },
      // Inject a backend-originated event so UI reachable only via the event
      // path (the deferred-update banner, #1520) can be driven by a test. The
      // effect above already returns early outside test mode, but this is the
      // one verb that reaches past the DOM into the Tauri backend, so re-check
      // at the call site: the guarantee "inert outside the harness" then holds
      // locally, independent of how the deps object was obtained.
      emitEvent: async (event, payload) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        await emit(event, payload);
      },
      // Abruptly sever an agent's transport in-process (#2573) so the automated
      // agent-reconnect grade (#2574) can drive a genuine transport break without
      // an operator or a fragile shell drop. Like emitEvent this reaches past the
      // DOM into the backend, so re-check test mode at the call site — the Tauri
      // command itself also refuses unless the test bridge is enabled, so a
      // production launch can never reach the sever.
      severAgentTransport: async (agentId) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        return await invoke<boolean>("test_sever_agent_transport", { agentId });
      },
      // Read a serial session's DSR / CTS / CD / RI from the device (#6770), so
      // a guided test on a looped adapter asserts the DTR / RTS levels. A pure
      // read: it never changes the port.
      readSerialInputLines: async (sessionId) =>
        await invoke<SerialInputLines | null>("get_serial_input_lines", { sessionId }),
      // Request this window's close through the real OS close path (#3720), so
      // the app's own `onCloseRequested` interceptor (#1903) decides whether to
      // prompt, detach, or destroy — the bridge never force-destroys. Deferred so
      // the response reaches the runner before a no-prompt close tears the page
      // (and its socket) down. Re-checks test mode like the other verbs that act
      // past the DOM.
      closeWindow: async () => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        clock.setTimeout(() => {
          getCurrentWindow()
            .close()
            .catch((err: unknown) =>
              frontendLog("test_bridge", `closeWindow failed: ${errorMessage(err)}`)
            );
        }, CLOSE_WINDOW_DEFER_MS);
      },
      // Istanbul coverage of an instrumented test build (#3657); undefined in
      // any other build, so the verb then answers null.
      getCoverage: () => (window as Window & { __coverage__?: unknown }).__coverage__,
      // Quit via AppHandle::exit(0) so an LLVM-instrumented backend writes its
      // coverage profile on the way out (#3657). Deferred like closeWindow, so
      // the response reaches the runner before the process goes away. The
      // Tauri command also refuses unless the test bridge is enabled.
      exitApp: async () => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        clock.setTimeout(() => {
          invoke("test_exit_app").catch((err: unknown) =>
            frontendLog("test_bridge", `exitApp failed: ${errorMessage(err)}`)
          );
        }, CLOSE_WINDOW_DEFER_MS);
      },
      // Answer the next native open/save dialog from the harness (#4122). The
      // fs grant comes first, so the stubbed path is usable by the time the app
      // reads or writes it. The Tauri command also refuses unless the test
      // bridge is enabled, and the stub itself is ignored outside test mode.
      stubNativeDialog: async (kind, path) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        if (path !== null) await invoke("test_allow_dialog_path", { path });
        setNativeDialogStub(kind, path);
      },
      // The backend window registry (#1900): the authoritative set of native
      // windows, independent of which ones have a bridge socket open.
      listWindows: () => listWindows(),
      // This window's frame and every monitor's work area, for the tear-off
      // placement grades (#7064). Read-only.
      windowGeometry: () => readWindowGeometry(getCurrentWindow(), availableMonitors),
      // Lay a window out for the tear-off grades (#7064). Acts past the DOM, so
      // re-check test mode here; the Tauri command also refuses unless the test
      // bridge is enabled.
      moveWindow: async (x, y) => {
        if (!isTestBridgeEnabled()) throw new Error("test bridge is not enabled");
        await invoke("test_move_window", { x, y });
      },
      // Drive the projection substrate for the assertion harness (#2164) over the
      // real transport + ProjectionClient cache. Lazily created and page-scoped
      // so a remount never drops live subscriptions.
      projection: {
        subscribe: (region) => getProjectionRecorder().subscribe(region),
        dispatch: (request) => getProjectionRecorder().dispatch(request),
        state: (subscriptionId) => getProjectionRecorder().state(subscriptionId),
        dropNext: (subscriptionId, count) =>
          getProjectionRecorder().dropNext(subscriptionId, count),
        resync: (subscriptionId) => getProjectionRecorder().resync(subscriptionId),
        unsubscribe: (subscriptionId) => getProjectionRecorder().unsubscribe(subscriptionId),
      },
    };

    const dispatch: BridgeDispatch = (command) => dispatchCommand(command, deps);

    // Point the page-lifetime runner socket at this mount's dispatch, so commands
    // always reach the current terminal registry even across a remount.
    latestDispatch = dispatch;

    window.__termihubTestBridge = {
      ready: true,
      version: BRIDGE_VERSION,
      dispatch,
    };
    frontendLog("test_bridge", `installed (v${BRIDGE_VERSION})`);

    // When the backend supplied a runner port, also connect out over WebSocket so
    // an external test runner can drive the app on every platform — including
    // macOS, where no WKWebView WebDriver exists (ADR-5). The socket is opened
    // once per page load and reused across remounts (see the module note above),
    // so a transient remount never drops the runner's connection.
    const port = getTestBridgePort();
    if (port && !runnerClient) {
      // Loopback by design: the runner launches the app on the same host, so the
      // server it hosts is always reachable at 127.0.0.1 — no host config needed.
      // Tag the socket with this window's label (#3720) so the runner can tell
      // the windows of a multi-window app apart and address each one; the main
      // window keeps behaving exactly as the single-window bridge did.
      const windowLabel = useAppStore.getState().windowLabel;
      runnerClient = runBridgeWebSocketClient({
        url: bridgeRunnerUrl(port, windowLabel),
        // Indirect through the holder so the live (latest) dispatch is used.
        dispatch: (command) => latestDispatch!(command),
        onOpen: () =>
          frontendLog("test_bridge", `ws connected to runner on :${port} as "${windowLabel}"`),
        onClose: () => frontendLog("test_bridge", "ws disconnected from runner"),
        onError: () => frontendLog("test_bridge", `ws error connecting to runner on :${port}`),
      });
      // Close the socket only when the page itself goes away.
      window.addEventListener("beforeunload", () => runnerClient?.close());
      frontendLog("test_bridge", `ws client connecting to runner on :${port}`);
    }

    return () => {
      // Only the in-process global is per-mount; the runner socket lives for the
      // whole page (closed on unload above), so a transient remount never drops it.
      delete window.__termihubTestBridge;
      frontendLog("test_bridge", "removed");
    };
  }, [
    getTerminalContent,
    scrollTerminal,
    getTerminalViewport,
    sendInputToTerminal,
    getTerminalHandles,
  ]);

  return null;
}
