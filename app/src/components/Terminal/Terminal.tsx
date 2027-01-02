import { useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { subscribeAutomationTyping } from "@/services/automationTypingMarks";
import { showHistoryInSidebar } from "@/components/AutomationSidebar/automationSections";
import { placeAutomationMark } from "./automationMarkDecorations";
import { sessionInputHidden } from "@/services/api";
import { beginConnectAttempt } from "@/store/connectProgressBridge";
import { ABORTED_CONNECT_MESSAGE } from "@/store/reconnectHelpers";
import { takePreconnectFailure } from "@/utils/preconnect";
import { connectTimeoutMessage } from "@/utils/connectTimeout";
import { Terminal as XTerm, type IDisposable } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { forgetTabHost, pathLinkContextFor, rememberTabHost } from "./terminalPathLinks";
import { TERMINAL_SEARCH_HIGHLIGHT_LIMIT } from "./terminalSearchPattern";
import {
  createInlineImagesController,
  registerInlineImagesController,
  shouldHoldOutputForInlineImages,
  type InlineImagesController,
} from "./inlineImages";
import "@xterm/xterm/css/xterm.css";
import "./Terminal.css";
import { TOP_NOTICE_INSET_VAR } from "./topNoticeInset";
import { SEARCH_BAR_RESERVE_VAR } from "./searchBarReserve";
import { backendRedriveSuppliesScrollback, repaintIfResumed } from "./agentReconnectScrollback";
import { sessionEndedByUser } from "./userEnd";
import { applyCombineEmoji } from "./unicodeWidth";
import { waitForUsableDimensions } from "./waitForUsableDimensions";
import { afterReplay, NO_REPLAY } from "./scrollbackReplay";
import { createHscrollProbe, syncHscrollBar, horizontalScrollElementWidth } from "./hscrollBar";
import { abortableDelay } from "@/utils/abortableDelay";
import { pushSessionLogging } from "./sessionAutoLogging";
import { ConnectionConfig } from "@/types/terminal";
import {
  createTerminal,
  cancelConnecting,
  setSessionLineEnding,
  resizeTerminal,
  closeTerminal,
  detachPersistentTab,
  getAgentSessionBuffer,
  replaySessionScrollback,
} from "@/services/api";
import {
  terminalDispatcher,
  type OutputChunk,
  type OutputHold,
  type OutputPosition,
} from "@/services/events";
import { sendInputDetached } from "@/services/detachedSessionInput";
import { useTerminalRegistry } from "./TerminalRegistry";
import {
  useAppStore,
  isResilientReconnectTabId,
  isBackendDrivenAgentReconnectTabId,
} from "@/store/appStore";
import { currentBroadcastView } from "@/store/broadcastBridge";
import { currentSettingsView } from "@/store/settingsBridge";
import {
  announceShownBell,
  forgetTabActivity,
  markTabActivitySeen,
  watchTabActivity,
} from "./tabActivity";
import { createBellFlash, resolveTerminalBell, ringTerminalBell } from "./terminalBell";
import { wireTerminalLeaveHint } from "./terminalLeaveKeys";
import { wireTerminalMouseModeHint } from "./terminalMouseMode";
import { currentEffectiveSettings, useEffectiveSettings } from "@/services/workspaceSettings";
import { getXtermTheme } from "@/themes";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { createSessionOutputFlow } from "@/utils/terminalFlowControl";
import { writeAllSliced, writeAllSlicedAsync } from "@/utils/slicedWrite";
import { TerminalOutputPump } from "@/utils/terminalOutputPump";
import { parseBackendError } from "@/utils/backendErrorCode";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";
import {
  sandboxHasParsers,
  sandboxSessionPending,
  enqueueSandboxTransform,
  enqueueSandboxMarker,
  enqueueSandboxPassthrough,
  sandboxNotifySessionStart,
  sandboxNotifySessionEnd,
  discardSandboxSession,
} from "@/plugins/sandbox/pluginSandboxHost";
import { resolveLineEnding } from "@/utils/lineEndings";
import {
  echoLocalInput,
  isSerialConfig,
  registerLocalEchoTarget,
  seedLocalEcho,
} from "@/services/serialLocalEcho";
import {
  clearHoveredTerminalLink,
  createOsc8LinkFilter,
  createTerminalLinkHandler,
  createTerminalPathLinkProvider,
  createWebLinkCallbacks,
} from "./terminalLinks";
import { getAllTabsAcrossGroupTrees, isTabInBackgroundPane } from "@/store/layoutSelectors";
import { findSerialPortHolderTab } from "@/store/tabQueries";
import {
  type DisconnectCause,
  disconnectCauseOf,
  dropTransportOf,
  reconnectedMarker,
  resumedMarker,
  sessionEndSeparator,
} from "./dropCopy";
import { writeMarkerAbovePrompt } from "./markerLine";
import { watchAgentInPlaceReopen } from "./agentReopenDivider";
import { closeTabAfterShellExit } from "@/utils/closeTabOnExit";
import { sessionUptimeAtExit } from "@/store/sessionUptime";
import { connectOverlayIdentity } from "@/utils/connectStages";
import { createTerminalScrollbar, type TerminalScrollbarController } from "./terminalScrollbar";
import { applyAgentSpawnFailure } from "./agentStateHandlers";
import { closeAgentTabSession } from "./agentTabClose";
import { parseOsc7Cwd, parseOsc9Cwd, routeTerminalKeyEvent } from "./terminalInputRouting";
import { watchDevicePixelRatio } from "./devicePixelRatioWatch";
import { keepScrollAreaAligned } from "./scrollAreaAlign";
import { fitIfSafe, isFitReady, isGridSettled, isProposedFitSafe, MIN_FIT_PX } from "./safeFit";
import { createWebglRenderer, type WebglRendererController } from "./webglRenderer";
import { createOrderedResize } from "./orderedResize";
import {
  holdSessionInput,
  lastSessionInputAt,
  RESIZE_INPUT_HOLD_MAX_MS,
} from "@/services/sessionInputGate";
import { createShellRedrawWait } from "./shellRedrawWait";
import { getRenderedCellWidth, remeasureCharSize } from "./xtermDimensions";
import { trackUserInput } from "./xtermUserInput";
import {
  applyInputCursor,
  forgetInputNudge,
  forgetTerminalInputSession,
  inputPauseReason,
  nudgeInputPaused,
  setTerminalInputSession,
  watchInputPause,
  type InputPauseReason,
} from "./inputReady";
import { fanOutBroadcastInput, looksLikeTerminalReply } from "./broadcastInput";
import { attachTerminalMouseClipboard } from "./terminalMouseClipboard";
import { attachTerminalWheelZoom } from "./terminalWheelZoom";
import { stepTerminalTextSize } from "@/services/terminalTextSize";
import {
  copyTerminalSelection,
  reportCopySelectionFailure,
} from "@/components/SplitView/TerminalContextMenu";
import { writeText as writeClipboardText } from "@tauri-apps/plugin-clipboard-manager";
import { getPlatform } from "@/utils/platform";
import {
  readTerminalPrompt,
  registerTerminalPrompt,
  screenPromptReader,
  textBeforeCursor,
  type PromptReader,
} from "@/services/passwordPrompt";
import {
  isHighContrastThemeActive,
  terminalMinContrastRatio,
  useHighContrastThemeActive,
} from "./terminalContrast";
import {
  CommandMarkTracker,
  type CommandMarksSnapshot,
  OSC_133,
  parseOsc133,
  registerCommandMarkTracker,
} from "@/services/commandMarks";
import {
  clearAwaitingFirstPrompt,
  expectsShellIntegrationMarks,
  markAwaitingFirstPrompt,
  useShellPromptStore,
} from "@/store/shellPromptStore";
import { SyntaxHighlightingEngine } from "@/services/syntaxHighlighting";
import { resolveHighlightingConfig, resolveActiveRules } from "@/services/syntaxHighlightingConfig";
import {
  currentSessionView,
  effectiveExited,
  isTabEvicted,
  onSessionView,
  sessionEndStripUp,
  waitForBackendAgentReconnectOutcome,
} from "@/store/sessionBridge";
import { markTerminalRefocusPending } from "./terminalRefocus";
import {
  resolveEstablishmentPlan,
  resolveBackendRedriveOutcome,
  classifyExitReason,
  agentSpawnRetryDelayMs,
  MAX_AGENT_SPAWN_ATTEMPTS,
} from "./terminalConnectionPlan";
import { callWaiter } from "@/utils/callWaiter";
import { errorMessage } from "@/utils/errorMessage";
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_SCROLLBACK,
  DEFAULT_TERMINAL_FACE,
  terminalFontFamily,
  terminalLineHeight,
} from "./terminalDefaults";
import { clock } from "@/utils/clock";
import { isFocusInOpenMenu } from "@/utils/focusGuard";
import { readConfigString } from "@/utils/connectionConfigFields";
import { terminalInputLabel } from "@/components/SplitView/paneA11y";

/** Encodes the scrollback lines termiHub writes itself (the exit line, #5955). */
const textEncoder = new TextEncoder();

const HORIZONTAL_SCROLL_COLS = 500;

const DEFAULT_CURSOR_STYLE = "block" as const;
const DEFAULT_CURSOR_BLINK = true;

// Fallback window for the workspace-launch initial command. The
// command is normally sent the moment the first output chunk arrives for the
// session (proof the backend is live and accepting input); this bounded timer
// is a pure safety net so the command is never silently dropped if a backend
// produces no early output. Kept at the historical 200 ms so the worst case is
// never slower than the previous fixed-delay behaviour.
const INITIAL_COMMAND_FALLBACK_MS = 200;

/**
 * Resolves a tab's display title from the current store so the connect success
 * toast can name the connection. Falls back to a generic label if the tab has
 * been removed by the time the connect resolves.
 */
/**
 * Record a failed spawn on the tab: the human message (machine marker stripped)
 * plus its typed failure kind from the backend's locale-independent error code,
 * so the connection overlay selects its hint structurally.
 */
function setClassifiedSpawnError(tabId: string, err: unknown): void {
  const parsed = parseBackendError(err);
  useAppStore
    .getState()
    .setTerminalSpawnError(
      tabId,
      parsed.message,
      connectionErrorKindFromCode(parsed.code, parsed.authFailure),
      parsed.refusedHostKey,
      parsed.authFailure?.reason === "methodNotOffered"
        ? parsed.authFailure.acceptedMethods
        : undefined,
      parsed.jumpHost
    );
}

/**
 * Fail the connect with the typed `busy` code when another tab already has
 * this tab's serial port open (#7109), naming that tab.
 */
function throwIfSerialPortOpenInTab(tabId: string): void {
  const holder = findSerialPortHolderTab(useAppStore.getState(), tabId);
  if (holder) {
    throw { code: "busy", message: `The serial port is already open in “${holder.title}”` };
  }
}

/** The saved connection a tab was opened from, if any (#3876). */
function resolveTabConnectionId(tabId: string): string | undefined {
  return getAllTabsAcrossGroupTrees().find((t) => t.id === tabId)?.connectionId;
}

/**
 * The session ids a persistent tab was showing before its reconnect (#7450):
 * its persistent entry's, the tab's own and the one it mounted with. The
 * backend keeps a persistent session's id when it reattaches the session that
 * survived (re-creating its proxy under the same id), and a new session gets a
 * new id — so a reconnect that lands on one of these resumed the same shell.
 */
function persistentSessionIdsOf(
  tabId: string,
  connectionId: string | undefined,
  mountedSessionId: string | null | undefined
): Set<string> {
  const ids = new Set<string>();
  const entryId = connectionId
    ? useAppStore.getState().persistentSessions[connectionId]?.sessionId
    : null;
  const tabSessionId = getAllTabsAcrossGroupTrees().find((t) => t.id === tabId)?.sessionId;
  for (const id of [entryId, tabSessionId, mountedSessionId]) {
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Scan the terminal buffer and return the rightmost occupied cell index.
 * Efficiently skips lines shorter than the current maximum.
 */
function getMaxLineCells(xterm: XTerm): number {
  const buffer = xterm.buffer.active;
  let maxCells = 0;
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    for (let x = line.length - 1; x >= maxCells; x--) {
      const cell = line.getCell(x);
      if (cell && cell.getChars() !== "") {
        maxCells = x + 1;
        break;
      }
    }
  }
  return maxCells;
}

/**
 * Set the visual scroll width based on the actual buffer content.
 * Width is at least the viewport width (fittedCols) so the scrollbar
 * only appears when content is actually wider.
 */
function updateHorizontalScrollWidth(xterm: XTerm, fitAddon: FitAddon, _container: HTMLElement) {
  const dims = fitAddon.proposeDimensions();
  if (!dims || dims.cols <= 0) return;

  // Use the actual rendered cell width from xterm's render service — the same
  // source FitAddon uses internally. FitAddon already subtracted the scrollbar
  // width from the available width before computing dims.cols, so using the
  // true cell width here ensures targetWidth stays within the scrollbar-free
  // area. Using container.clientWidth / dims.cols would produce a slightly
  // inflated cell width (full width ÷ reduced cols), pushing targetWidth back
  // to full container width and hiding content under the right-side scrollbar.
  // The private-internals read is isolated behind the typed `xtermDimensions`
  // adapter, whose test fails loudly if an xterm upgrade restructures the shape
  // — no public xterm API exposes this sub-pixel width.
  const cellWidth = getRenderedCellWidth(xterm);
  if (!cellWidth) return;

  const contentCols = getMaxLineCells(xterm);
  const effectiveCols = Math.max(contentCols, dims.cols);
  const targetWidth = Math.ceil(effectiveCols * cellWidth);

  const xtermEl = xterm.element;
  if (xtermEl) {
    // .xterm is border-box with the command-mark inset as left padding (#5693),
    // so it is that much wider than the screen it holds.
    xtermEl.style.width = horizontalScrollElementWidth(xtermEl, targetWidth) + "px";
    const screen = xtermEl.querySelector(".xterm-screen") as HTMLElement | null;
    if (screen) {
      screen.style.width = targetWidth + "px";
    }
  }
}

/**
 * Resize the PTY to a wide column count (prevents wrapping) and set
 * the visual scroll width to match the actual content.
 */
function applyHorizontalScrollResize(xterm: XTerm, fitAddon: FitAddon, container: HTMLElement) {
  const dims = fitAddon.proposeDimensions();
  if (!dims || dims.cols <= 0) return;

  xterm.resize(HORIZONTAL_SCROLL_COLS, dims.rows);
  updateHorizontalScrollWidth(xterm, fitAddon, container);
}

/**
 * Remove horizontal scrolling layout and restore normal fit.
 */
function removeHorizontalScrollResize(xterm: XTerm, fitAddon: FitAddon) {
  const xtermEl = xterm.element;
  if (xtermEl) {
    xtermEl.style.width = "";
    const screen = xtermEl.querySelector(".xterm-screen") as HTMLElement | null;
    if (screen) {
      screen.style.width = "";
    }
  }
  // Never fit to the 2x1 floor of an unsized container (#2700, #5025).
  if (isProposedFitSafe(fitAddon)) fitAddon.fit();
}

/**
 * Resolve the effective line ending for a tab (per-connection override > global
 * default > LF) and push it to the backend so its `send_input` choke point
 * normalizes this session's input. Resolved imperatively from the store so it
 * works from both the establishment flow and the settings-change effect.
 */
async function pushLineEnding(tabId: string, sessionId: string): Promise<void> {
  const s = useAppStore.getState();
  const ending = resolveLineEnding(
    s.tabTerminalOptions[tabId]?.lineEnding,
    currentSettingsView().defaultLineEnding
  );
  try {
    await setSessionLineEnding(sessionId, ending);
  } catch (e) {
    frontendLog(
      "terminal",
      `failed to set line ending for session ${sessionId}: ${errorMessage(e)}`
    );
  }
}

interface TerminalProps {
  tabId: string;
  config: ConnectionConfig;
  isVisible: boolean;
  /**
   * Whether the terminal is actually on screen — its panel's active tab in the
   * active tab group. Drives the WebGL context lease (#4308): only on-screen
   * terminals hold a WebGL2 context. Defaults to `isVisible`.
   */
  isOnScreen?: boolean;
  existingSessionId?: string | null;
  /** Optional command to send after the session connects. */
  initialCommand?: string;
  /** When set, closing this tab detaches from the persistent session instead of killing it. */
  persistentConnectionId?: string;
  /**
   * `true` when this tab was opened via the CLI/context-menu spawn path (#1446,
   * #1466). Forwarded to the backend on connect so the spawned origin is
   * recorded on the session registry — the source of truth the Open Connections
   * panel groups "Spawned Containers" from, surviving this tab's close.
   */
  spawned?: boolean;
  /**
   * `true` when this tab was hydrated into a destination window by a "move to
   * window" re-parent (#1900). On (re)attach the terminal fetches and replays
   * the session's ring-buffered scrollback once so the fresh xterm repaints
   * history. Ignored for persistent tabs (they replay via the agent buffer).
   */
  replayScrollbackOnAttach?: boolean;
  /**
   * The session's name as its tab shows it. Names the terminal's input,
   * "Terminal: prod-db", so a screen reader says which session it is in
   * (#6594). Unset keeps xterm's own "Terminal input".
   */
  title?: string;
}

/**
 * Name xterm's helper textarea, the terminal's input, after its session
 * (#6594). xterm names it once at `open()` and never again, so this is the
 * only writer after that.
 */
function labelTerminalInput(xterm: XTerm, title: string | undefined): void {
  if (!title) return;
  const input = xterm.textarea ?? xterm.element?.querySelector("textarea") ?? null;
  input?.setAttribute("aria-label", terminalInputLabel(title));
}

/**
 * How long (ms) a just-shown terminal waits for its show-time fit before it
 * runs the fit itself, so held input is not released ahead of a late resize.
 */
export const SHOW_FIT_STALL_MS = 150;

/**
 * Manages an xterm.js instance and its PTY backend connection.
 * Creates an imperative DOM element registered with the TerminalRegistry.
 * Renders nothing — TerminalSlot handles display by adopting the DOM element.
 */
export function Terminal({
  tabId,
  config,
  isVisible,
  isOnScreen = isVisible,
  existingSessionId,
  initialCommand,
  persistentConnectionId,
  spawned,
  replayScrollbackOnAttach,
  title,
}: TerminalProps) {
  const retryCount = useAppStore((s) => s.terminalRetryCounters[tabId] ?? 0);
  const terminalElRef = useRef<HTMLDivElement | null>(null);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const hscrollProbeRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const scrollbarRef = useRef<TerminalScrollbarController | null>(null);
  const xtermRef = useRef<XTerm | null>(null);
  // The paused-input cursor (#9117): whether input is paused, and how to apply it.
  const cursorPausedRef = useRef(false);
  const applyCursorRef = useRef<() => void>(() => {});
  const fitAddonRef = useRef<FitAddon | null>(null);
  // Per-terminal syntax-highlighting engine (epic #1696). Created alongside the
  // xterm instance and disposed on the same boundary, so a reconnect (retryCount
  // bump re-runs the creation effect) rebuilds it cleanly. Null while no xterm
  // exists.
  const highlightEngineRef = useRef<SyntaxHighlightingEngine | null>(null);
  const commandMarksRef = useRef<CommandMarkTracker | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  // How the tab's last session ended (#7077), so the reconnect marker only says
  // "running programs were lost" after a dropped link. Consumed by the marker.
  const lastEndCauseRef = useRef<DisconnectCause | undefined>(undefined);
  // Serialized scrollback of the previous xterm instance, captured just before
  // it is disposed on a reconnect (retryCount bump re-runs the creation effect
  // and tears the instance down). Replayed into the fresh xterm so the
  // scrollback the disconnect overlay promises survives — and, if the reconnect
  // itself fails, is still visible under the "Reconnect failed" overlay (#1126).
  const scrollbackSnapshotRef = useRef<string | null>(null);
  // OSC 133 command marks captured alongside `scrollbackSnapshotRef`: the
  // serialized snapshot cannot carry OSC 133, so the marks are exported from the
  // tracker at teardown and rebuilt after the snapshot is replayed (#3420).
  const commandMarksSnapshotRef = useRef<CommandMarksSnapshot | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  // The set of connect ids (`${tabId}:${retryCount}`) whose backend handshake is
  // currently in flight, so teardown can abort them (#952). Tracked PER attempt
  // rather than as a single shared boolean: overlapping attempts each add/remove
  // their own id, so a stale attempt that settles late can no longer clear the
  // flag out from under a live attempt and skip its cancel on teardown (#1214).
  const connectInFlightRef = useRef<Set<string>>(new Set());
  const horizontalScrollingRef = useRef(false);
  const userScrolledUpRef = useRef(false);
  const lastInputTimeRef = useRef(0);
  const contentDirtyRef = useRef(false);
  // Whether the WebGL renderer is currently driving this terminal (#2107). The
  // WebGL addon repaints its whole canvas each frame, so the per-flush full-
  // viewport refresh (a DOM-renderer paint fix for #1849) is redundant work
  // under WebGL. Gated on this ref so the refresh is skipped while WebGL is
  // active but resumes the moment the context is lost and xterm falls back to
  // the DOM renderer mid-session. Lives at component scope so the output-flush
  // effect and the terminal-init effect (which owns the addon) share it.
  const webglRendererActiveRef = useRef(false);
  // WebGL context lease of the live xterm (#4308): acquired while the terminal
  // is on screen, released while it is hidden. Created and disposed with the
  // xterm instance; `isOnScreenRef` carries the latest visibility into the
  // creation effect, which does not re-run on visibility changes.
  const webglRendererRef = useRef<WebglRendererController | null>(null);
  const isOnScreenRef = useRef(isOnScreen);
  // The latest title, for the creation effect, which does not re-run on a
  // rename (#6594).
  const titleRef = useRef(title);
  titleRef.current = title;
  // The latest connection config, for the path links' context (#8834).
  const configRef = useRef(config);
  configRef.current = config;
  // A fit deferred while the terminal was off screen (#4863). A hidden terminal
  // draws with the DOM renderer, whose cell differs from WebGL's, so fitting it
  // there and again on show cost its PTY two resizes per container change. The
  // fit is instead run once, when the terminal is next shown (see the
  // isOnScreen layout effect), on the renderer it is shown with.
  const hiddenFitPendingRef = useRef(false);
  // Set by a layout-effect cleanup, which React runs before any passive-effect
  // cleanup on unmount. Lets the xterm teardown tell a final unmount (tab,
  // group or window close — the instance is discarded) from an effect re-run
  // such as a reconnect, and skip the full-scrollback serialization on the
  // former (#4308).
  const isUnmountingRef = useRef(false);
  // Inline-image controller for the live xterm. Created and disposed
  // with the xterm instance; the settings effect below toggles it live.
  const inlineImagesRef = useRef<InlineImagesController | null>(null);
  // Cancellation token for a teardown (persistent-detach / close) deferred on
  // unmount. Rather than a wall-clock `setTimeout(…, 50)` guess,
  // the teardown is deferred to a microtask so a same-tick effect
  // re-run — React StrictMode's dev unmount→remount, or a reconnect (retryCount
  // dep change) — can cancel it before the backend session is torn down. The
  // re-run's `setupTerminal` synchronously flips `cancelled` on this token
  // (below); because the teardown runs in a microtask (which drains only after
  // the synchronous effect-flush that performs the re-mount), it deterministically
  // observes that flag. A genuine unmount has no re-run, so nothing flips the
  // flag and the microtask proceeds. This replaces the fragile 50ms delay with a
  // spec-defined ordering keyed off an actual React lifecycle fact.
  const pendingCloseRef = useRef<{ cancelled: boolean } | null>(null);
  const isViewModeRef = useRef(false);
  // Capture existingSessionId at mount time only. After the Terminal creates a
  // session, TerminalRegistry.registerSession writes the session ID back to the
  // Zustand store (via setTabSessionId) so the file browser can observe it.
  // That store update propagates the session ID back as the existingSessionId
  // prop, which would change setupTerminal's closure and trigger a re-setup —
  // destroying the live xterm and leaving a blank terminal. Using a mount-time
  // ref keeps setupTerminal stable after the initial connect.
  const initialSessionIdRef = useRef(existingSessionId);
  // One-shot: replay the moved session's scrollback on the first attach after a
  // cross-window re-parent (#1900). Captured at mount so a later store write does
  // not re-trigger it; cleared once consumed.
  const replayScrollbackRef = useRef(replayScrollbackOnAttach);
  // Keep the latest persistentConnectionId in a ref so the terminal-creation
  // effect below can read it without listing it as a dependency. Adding it to
  // that effect's deps would dispose and recreate the live xterm instance and
  // its backend session whenever the prop changed — the same churn we avoid for
  // existingSessionId above. The value is only read on (re)connect to decide
  // whether to replay the local scrollback snapshot, so a ref preserves the
  // exact behavior while satisfying react-hooks/exhaustive-deps (#1271).
  const persistentConnectionIdRef = useRef(persistentConnectionId);
  useEffect(() => {
    persistentConnectionIdRef.current = persistentConnectionId;
  }, [persistentConnectionId]);
  const {
    register,
    unregister,
    getSessionId,
    registerSession,
    unregisterSession,
    copySelectionToClipboard,
    pasteToTerminal,
    registerSearchAddon,
    parkingRef,
  } = useTerminalRegistry();

  // Keep the view-mode ref in sync so the key handler (registered once per xterm
  // instance) can consult current state without being recreated on every render.
  useEffect(() => {
    isViewModeRef.current = useAppStore.getState().terminalViewMode[tabId] ?? false;
    return useAppStore.subscribe((state) => {
      isViewModeRef.current = state.terminalViewMode[tabId] ?? false;
    });
  }, [tabId]);

  const setupTerminal = useCallback(
    async (xterm: XTerm, fitAddon: FitAddon, signal: AbortSignal, connectId: string) => {
      // This effect run is "canceled" once its AbortSignal fires (the effect torn
      // down / superseded). Derived from the signal so every synchronous guard
      // below stays a cheap `isCanceled()` read while the backend waits cancel
      // promptly off the signal's `abort` event (no 100ms cancel-polling).
      const isCanceled = () => signal.aborted;

      // Cancel any pending deferred teardown from a same-tick unmount (React
      // StrictMode's unmount→remount, or an effect re-run such as a reconnect).
      // The teardown is a microtask, so flipping this token synchronously here —
      // before the microtask drains — deterministically prevents it firing into
      // the session this run is about to (re)establish.
      if (pendingCloseRef.current !== null) {
        pendingCloseRef.current.cancelled = true;
        pendingCloseRef.current = null;
      }

      // The output collected for this setup while it repaints (#5990).
      const outputHold: { current: OutputHold | null } = { current: null };
      try {
        // Ensure the global Tauri event listener is registered before
        // creating the backend session — otherwise early output events
        // emitted by the PTY reader thread are silently lost.
        await terminalDispatcher.init();
        if (isCanceled()) return;

        // Fit to the actual container dimensions before creating the session.
        // The initial fit in the outer effect runs while the element is in
        // "parking" (hidden, zero-size), so xterm.cols is still the 80-col
        // default at that point.  Fitting here — after the element has been
        // moved to its real slot by the portal system — gives the correct
        // terminal width.  This width is injected into the connection config
        // so the backend uses it for PTY sizing and the OSC 7 erase
        // calculation, which must know how many lines the echo occupies.
        // Still parked, the fit would propose 2x1 and spawn the PTY at it
        // (#5025): keep xterm's grid then; the first real fit resizes the PTY.
        try {
          fitIfSafe(terminalElRef.current, fitAddon);
        } catch (err) {
          // Once per connect: fall back to the current xterm dimensions.
          frontendLog(
            "terminal",
            `pre-connect fit failed, using ${xterm.cols}x${xterm.rows} tab=${tabId}: ${errorMessage(err)}`
          );
        }
        // Build a config that carries the actual terminal dimensions so the
        // backend creates the PTY at the right size and calculates the OSC 7
        // line-erase correctly.  Only override cols/rows when they are valid
        // (> 0); otherwise keep whatever the connection config specifies.
        // "Start container and connect" (#6993): this connect asks the backend
        // to start the stopped container it attaches to. One-shot, cleared once
        // the session is up (or by a plain Retry).
        const startContainer =
          useAppStore.getState().terminalStartContainerOnConnect[tabId] ?? false;
        const sized = xterm.cols > 0 && xterm.rows > 0;
        const sessionConfig: typeof config =
          sized || startContainer
            ? {
                ...config,
                config: {
                  ...(config.config as Record<string, unknown>),
                  ...(sized ? { cols: xterm.cols, rows: xterm.rows } : {}),
                  ...(startContainer ? { startStoppedContainer: true } : {}),
                },
              }
            : config;

        // Determine connection mode. Remote-session tabs (agent-mediated) use
        // auto-retry on failure; direct connections use user-driven retry.
        const isAgentSession = config.type === "remote-session";
        const agentId = isAgentSession
          ? (config.config as { agentId?: string }).agentId
          : undefined;

        // ── Connection loop ────────────────────────────────────────────────
        // For workspace-restore the session already exists — skip the loop.
        let sessionId: string;

        // Where the scrollback this tab repainted ends in the session's output
        // stream (#5990): live output before it is on screen already.
        let replayEnd = NO_REPLAY;
        /**
         * The stream a re-attach snapshot was taken of, also when it held nothing
         * to repaint (#6110): the exit of an older one does not end this tab.
         */
        let snapshotEpoch = 0;
        // Set by a resumed session's repaint, see `ResumedRepaint`.
        let takeTyped: () => string[] = () => [];
        let beforeFirstOutput: (() => void) | null = null;
        // Output of a session being repainted is collected until the tab
        // subscribes below (or is torn down, or fails to set up).
        const holdOutput = (sid: string) => {
          const hold = terminalDispatcher.holdOutput(sid);
          outputHold.current = hold;
          signal.addEventListener("abort", hold.release, { once: true });
        };
        const takeHeldOutput = () => outputHold.current?.drain() ?? [];

        // Decide whether to reattach to an existing session or start fresh.
        // On the initial mount we reattach to the session captured at mount
        // time (workspace restore / persistent attach). On a reconnect
        // (retryCount > 0) that session is dead — reattaching to it would wire
        // the tab to a corpse and the reconnect would spin forever. So instead
        // we start fresh: a persistent tab restarts its background session and
        // reattaches to the new live id; any other tab creates a new session.
        const isReconnect = (useAppStore.getState().terminalRetryCounters[tabId] ?? 0) > 0;
        // "Start new shell" (#2512): the one-shot force-fresh flag makes this
        // reconnect create a brand-new session instead of re-attaching an
        // unrecoverable one. Consumed here so a later reconnect re-attaches as
        // usual.
        const forceFresh = useAppStore.getState().terminalForceFreshReconnect[tabId] ?? false;
        if (forceFresh) {
          useAppStore.setState((s) => {
            const next = { ...s.terminalForceFreshReconnect };
            delete next[tabId];
            return { terminalForceFreshReconnect: next };
          });
        }
        // Classify the establishment path with the pure selector. It
        // reads only this explicit snapshot — the corpse guard (never reattach
        // to the dead mount-time id on reconnect) and the never-fall-through rule
        // (a `reconnecting` region always awaits the backend redrive) live there.
        // The side-effectful effect for the chosen kind runs inline below.
        const plan = resolveEstablishmentPlan({
          isReconnect,
          forceFresh,
          hasPersistentConnection: !!persistentConnectionId,
          regionStatus: currentSessionView()[tabId]?.status,
          initialSessionId: initialSessionIdRef.current ?? null,
          replayScrollbackOnAttach: !!replayScrollbackRef.current,
        });
        let reattachSessionId: string | null;
        // A persistent reconnect that reattached the tab's own, still-running
        // session (the same session id) rather than starting a new one (#7450).
        let persistentResumed = false;
        switch (plan.kind) {
          case "freshCreate":
            // Skip every re-attach branch: a fresh `create_connection` below opens
            // a new shell for the tab. This is an initial connect, an explicit
            // "start new shell" (force-fresh), or a user-initiated reconnect (the
            // user clicked Reconnect / Try Again). `setTerminalConnecting(true)`
            // there dispatches `session.connect`, resetting the region to
            // `connecting`.
            reattachSessionId = null;
            break;
          case "restartPersistent": {
            // Persistent/agent tab: restart the background session and reattach
            // to its (possibly new) live id — never to the dead mount-time id.
            const knownIds = persistentSessionIdsOf(
              tabId,
              persistentConnectionId,
              initialSessionIdRef.current
            );
            reattachSessionId = await useAppStore.getState().restartPersistentSessionForTab(tabId);
            persistentResumed = reattachSessionId !== null && knownIds.has(reattachSessionId);
            break;
          }
          case "awaitBackendRedrive": {
            // Backend-driven automatic reconnect (#2205 PR-B): a genuine drop folded
            // the `session-lifecycle` region to `reconnecting` and the backend
            // redrive is the SOLE reconnect authority — it re-establishes the
            // transport (agent or direct SSH), mints a fresh backend session id and
            // publishes it to the region, parking/retrying for however long the drop
            // lasts. The client must NOT drive the transport in parallel — its create
            // loop / agent engine are non-idempotent and would double-drive the very
            // transport the backend is re-establishing. So wait for the backend
            // loop's terminal outcome and never fall through to the client create
            // below:
            //   • reattach    → attach I/O to the fresh backend session id;
            //   • giveup      → settle the tab disconnected (backend exhausted);
            //   • sessionLost → the transport came back but the live agent session
            //                   was unrecoverable (#2512);
            //   • canceled    → the effect was torn down.
            const outcome = await waitForBackendAgentReconnectOutcome(
              tabId,
              sessionIdRef.current,
              signal
            );
            // The *decision* — which action the settled outcome warrants — is a
            // pure function of the outcome and the effect's cancel state.
            // The concrete store side effects for the chosen action run inline
            // below, unchanged.
            const redrive = resolveBackendRedriveOutcome({ outcome, isCanceled: isCanceled() });
            if (redrive.kind === "abandon") return;
            if (redrive.kind === "settleGaveUp") {
              useAppStore.getState().settleBackendReconnectGaveUp(tabId, redrive.error);
              return;
            }
            if (redrive.kind === "settleSessionLost") {
              // The transport came back but the live agent session was
              // unrecoverable (#2512). Never silently mint a replacement: settle
              // the tab into the terminal session-lost state, whose overlay offers
              // an explicit "start new shell" action.
              useAppStore.getState().settleSessionLost(tabId);
              return;
            }
            reattachSessionId = redrive.sessionId;
            break;
          }
          case "reattach":
            // Initial mount: reattach to the session captured at mount time
            // (workspace restore / persistent attach / cross-window re-parent).
            // The scrollback-replay dance below keys off persistentConnectionId /
            // replayScrollbackRef exactly as before (mirrored by plan.replay).
            reattachSessionId = plan.sessionId;
            break;
        }
        // A `restartPersistent` / `awaitBackendRedrive` awaited above; the create
        // loop and reattach block below have their own cancel checks, and on the
        // no-await paths (fresh / reattach) the signal cannot have newly aborted.
        if (isCanceled()) return;

        if (reattachSessionId) {
          sessionId = reattachSessionId;
          holdOutput(sessionId);
          // Clear the pre-connect overlay state that reconnectTerminal set
          // (terminalConnecting=true to show the overlay immediately). Only the
          // createTerminal path below clears these otherwise. This must happen
          // BEFORE the reattach buffer replay: SplitView keeps the xterm element
          // parked while terminalConnecting is set, which would starve
          // waitForUsableDimensions of a real width and render the scrollback at
          // ~2 columns. The terminalReattaching flag set below still shows the
          // overlay during the fetch.
          useAppStore.getState().setTerminalConnecting(tabId, false);
          useAppStore.getState().setTerminalAutoRetrying(tabId, 0);
          useAppStore.getState().setTerminalSpawnError(tabId, null);
          if (persistentConnectionId) {
            // Show the reattaching overlay while we fetch and replay the scrollback buffer.
            useAppStore.getState().setTerminalReattaching(tabId, true);
            // Clear any exit that arrived for this session before we subscribed.
            // This prevents a stale exit from a previous attachment (e.g. temporary
            // agent-connection drop that was since recovered) from firing as "[Process
            // exited]" on the new tab.  Any exit that fires AFTER this point will be
            // buffered and delivered when subscribeExit is called below.
            terminalDispatcher.clearPendingExit(sessionId);
            frontendLog("terminal", `Reattaching persistent session ${sessionId}, fetching buffer`);
            try {
              const { data: buffer, ...end } = await getAgentSessionBuffer(sessionId);
              if (isCanceled()) return;
              snapshotEpoch = end.epoch;
              if (buffer.length > 0) {
                // Drop the reattaching flag BEFORE writing the buffer.
                // SplitView swaps TerminalSlot for TerminalConnectionOverlay
                // while the flag is true (see SplitView.tsx ~660), which
                // unmounts the slot and parks the xterm element in the 1x1
                // hidden container.  Writing the buffer then renders the
                // scrollback at parking dimensions (e.g. 2x1), and xterm.js's
                // later reflow cannot recover the trailing prompt because zsh
                // emits per-character cursor-positioning sequences.  Clearing
                // the flag now lets the slot remount and re-adopt the element
                // back into its real container; the wait below blocks until
                // that has happened.
                useAppStore.getState().setTerminalReattaching(tabId, false);
                await waitForUsableDimensions(xterm, fitAddon, isCanceled);
                if (isCanceled()) return;
                // DEBUG/reattach: confirm dimensions + container size after the wait.
                frontendLog(
                  "terminal",
                  `DEBUG/reattach buffer=${buffer.length}B writing at xterm=${xterm.cols}x${xterm.rows} el=${terminalElRef.current?.offsetWidth ?? 0}x${terminalElRef.current?.offsetHeight ?? 0}`
                );
                // xterm.reset() keeps markers on the old buffer alive; drop the
                // tracked command marks so the OSC 133 in the replayed raw
                // buffer rebuilds them without duplicates (#3420).
                commandMarksRef.current?.reset();
                xterm.reset();
                await writeAllSlicedAsync(xterm, buffer);
                // `attach_session` on the agent (called via reconnect_existing
                // during apiAttachPersistentTab) makes the daemon forward its
                // ring buffer as live `connection.output` as well. Those chunks
                // may still be arriving, next to output that is really new:
                // the subscription below tells them apart by position.
                replayEnd = end;
              }
            } catch (err) {
              frontendLog("terminal", `Failed to fetch reattach buffer: ${errorMessage(err)}`);
            } finally {
              // Idempotent: clears the flag in the empty-buffer + error paths
              // where the early clear above did not run.
              if (!isCanceled()) {
                useAppStore.getState().setTerminalReattaching(tabId, false);
              }
            }
            if (isCanceled()) return;
          } else if (replayScrollbackRef.current) {
            // Cross-window re-parent (#1900): the backend session kept running,
            // so repaint history from its 1 MiB ring buffer into this fresh
            // xterm. Mirrors the persistent-reattach replay dance above.
            useAppStore.getState().setTerminalReattaching(tabId, true);
            frontendLog("terminal", `Replaying scrollback for moved session ${sessionId}`);
            try {
              const { data: buffer, ...end } = await replaySessionScrollback(sessionId);
              if (isCanceled()) return;
              snapshotEpoch = end.epoch;
              if (buffer.length > 0) {
                useAppStore.getState().setTerminalReattaching(tabId, false);
                await waitForUsableDimensions(xterm, fitAddon, isCanceled);
                if (isCanceled()) return;
                // xterm.reset() keeps markers on the old buffer alive; drop the
                // tracked command marks so the OSC 133 in the replayed raw
                // buffer rebuilds them without duplicates (#3420).
                commandMarksRef.current?.reset();
                xterm.reset();
                await writeAllSlicedAsync(xterm, buffer);
                replayEnd = end;
              }
            } catch (err) {
              frontendLog(
                "terminal",
                `Failed to replay moved-session scrollback: ${errorMessage(err)}`
              );
            } finally {
              if (!isCanceled()) {
                useAppStore.getState().setTerminalReattaching(tabId, false);
              }
              // One-shot: clear the tab flag so a later render never replays again.
              replayScrollbackRef.current = false;
              useAppStore.getState().clearPendingScrollbackReplay(tabId);
            }
            if (isCanceled()) return;
          }
        } else {
          // A saved-credential pre-connect already failed for this tab (#5180):
          // show that failure (Retry reconnects) instead of connecting again.
          if (!isReconnect) {
            const preFailure = takePreconnectFailure(tabId);
            if (preFailure.found) {
              setClassifiedSpawnError(tabId, preFailure.error);
              return;
            }
          }
          let attempt = 0;
          let resolved: string | null = null;

          while (!isCanceled()) {
            // A closing window starts no new attempt (#5112).
            if (useAppStore.getState().windowSessionsEnding) return;
            useAppStore.getState().setTerminalConnecting(tabId, true);

            try {
              // Do NOT assume the PTY was created at xterm's size: the
              // backends spawn at their own default (80x24) and ignore the
              // cols/rows carried in the config. The resize tracking below
              // therefore starts unknown (0x0), so the post-setup sync always
              // pushes the fitted size once. Otherwise a terminal fitted before
              // createTerminal (say 117x36) believed its PTY matched and never
              // resized it, leaving the shell at 80x24 until some later layout
              // change (#4017).
              // Pass a UNIQUE per-attempt connect id so closing the tab while
              // connecting can abort the in-flight handshake (#952) — and so an
              // overlapping retry/reconnect never shares the previous attempt's
              // id. If it did, the old effect's cleanup would cancel the fresh
              // attempt's token instead of its own (#1125).
              connectInFlightRef.current.add(connectId);
              // Mark the connection as starting so a window close or app quit in
              // this gap lists it, and ends it, instead of skipping it (#5112).
              useAppStore.getState().setConnectStarting(tabId, connectId);
              // A fresh attempt starts its stepper from the first stage (#5068)
              // and ignores late reports from an earlier attempt (#5081).
              beginConnectAttempt(tabId, connectId);
              // A fresh shell with integration on is "starting" until its first
              // OSC 133 mark: it may be blocked on a startup question (#5891).
              if (expectsShellIntegrationMarks(config)) markAwaitingFirstPrompt(tabId);
              try {
                // A serial port another tab already has open is not opened a
                // second time: its screen offers Switch to tab (#7109).
                throwIfSerialPortOpenInTab(tabId);
                // Pass the tab's resilient-reconnect determination (#2439) so a
                // genuine drop is folded server-side as `session.reconnect` vs
                // `session.dropped`, converging with `setTerminalExited`. Computed
                // from the live store the same way the client's drop path does.
                const resilientReconnect = isResilientReconnectTabId(tabId);
                // Name the saved connection (#3876) so a file transfer on this
                // session can be resumed after the session is gone.
                resolved = await createTerminal(
                  sessionConfig,
                  connectId,
                  spawned,
                  resilientReconnect,
                  undefined,
                  resolveTabConnectionId(tabId)
                );
              } finally {
                connectInFlightRef.current.delete(connectId);
              }

              if (isCanceled()) {
                useAppStore.getState().setConnectStarting(tabId, null);
                fireAndForget(closeTerminal(resolved), `close canceled session ${resolved}`);
                return;
              }
              if (useAppStore.getState().windowSessionsEnding) {
                // The window close was confirmed while this connection was still
                // starting: end it now instead of leaving it running (#5112).
                frontendLog("terminal", `Closing session ${resolved} that started after close`);
                await closeTerminal(resolved).catch((closeErr: unknown) => {
                  frontendLog(
                    "terminal",
                    `Failed to close late session ${resolved}: ${errorMessage(closeErr)}`
                  );
                });
                useAppStore.getState().setConnectStarting(tabId, null);
                return;
              }
              useAppStore.getState().setConnectStarting(tabId, null);
              // Success — clear all pre-connect overlay state. The green tab dot
              // and the remote prompt confirm the connect; no toast (#5859).
              useAppStore.getState().setTerminalConnecting(tabId, false);
              useAppStore.getState().setTerminalAutoRetrying(tabId, 0);
              useAppStore.getState().setTerminalSpawnError(tabId, null);
              if (startContainer) {
                useAppStore.setState((st) => {
                  const next = { ...st.terminalStartContainerOnConnect };
                  delete next[tabId];
                  return { terminalStartContainerOnConnect: next };
                });
              }
              // List the new session under its agent right away (#5907): the
              // agent's list is otherwise only refreshed when the agent connects.
              if (agentId) void useAppStore.getState().refreshAgentSessions(agentId);
              break;
            } catch (err) {
              useAppStore.getState().setConnectStarting(tabId, null);
              if (isCanceled()) return;
              useAppStore.getState().setTerminalConnecting(tabId, false);

              if (isAgentSession && agentId) {
                // The client create loop is only reached for an initial connect or a
                // user-initiated reconnect (the region-`reconnecting` branch above
                // awaits the backend redrive and never falls through here), so the
                // backend is not driving this tab in parallel — the client agent
                // engine (connectRemoteAgent + park + bounded MAX_AGENT_SPAWN_ATTEMPTS)
                // is the correct driver, with no double-drive risk (#2205 PR-B).
                //
                // The decision and the effects of every terminal outcome
                // — auth failure, park waiting for the agent, re-establish a gone
                // agent then park, give up — live in `applyAgentSpawnFailure`.
                const action = applyAgentSpawnFailure({
                  tabId,
                  agentId,
                  err,
                  attempt,
                  maxAttempts: MAX_AGENT_SPAWN_ATTEMPTS,
                  setClassifiedSpawnError,
                  sessionType: readConfigString(config, "sessionType"),
                });
                if (action.kind !== "retryAfterDelay") return;

                // action.kind === "retryAfterDelay": the agent is up but the
                // session creation failed transiently; advance the attempt
                // counter and auto-retry after the shared policy's backoff
                // (#5397) — the same budget and windows as every reconnect loop.
                attempt = action.attempt;

                // Keep this attempt's failure as the overlay's "why" line, then
                // show "Attempt n of N · next try in Ns" for the backoff window.
                // setTerminalAutoRetrying also clears the connect deadline.
                setClassifiedSpawnError(tabId, err);
                const delayMs = agentSpawnRetryDelayMs(attempt);
                useAppStore
                  .getState()
                  .setTerminalAutoRetrying(tabId, attempt, clock.now() + delayMs);

                // Cancels promptly off the signal's `abort` event (tab close /
                // user retry) — no polling (#4381).
                await abortableDelay(delayMs, signal);
                if (isCanceled()) return;

                // The window is over: the attempt now runs ("Attempt n of N").
                useAppStore.getState().setTerminalAutoRetrying(tabId, attempt);
              } else {
                // Direct connection (SSH, Telnet, serial, local) — show error.
                // An attempt the user aborted (or the client deadline ended)
                // keeps that outcome; its cancelled connect's rejection is noise.
                const shown = useAppStore.getState().terminalSpawnErrors[tabId];
                if (
                  shown === ABORTED_CONNECT_MESSAGE ||
                  shown === connectTimeoutMessage("connecting")
                ) {
                  return;
                }
                // Strip any backend code marker so a machine token
                // (e.g. an auth-failure signal) never leaks into the overlay,
                // and keep the code as the typed failure kind.
                setClassifiedSpawnError(tabId, err);
                // The backend folds only an initial attempt's failure; settle a
                // retry's here so the overlay leaves "Connecting…" (#5081).
                useAppStore
                  .getState()
                  .settleFailedConnect(
                    tabId,
                    useAppStore.getState().terminalSpawnErrors[tabId] ?? ""
                  );
                return;
              }
            }
          }

          if (isCanceled() || resolved === null) return;
          sessionId = resolved;
        }
        // ── End connection loop ────────────────────────────────────────────

        sessionIdRef.current = sessionId;
        registerSession(tabId, sessionId);
        setTerminalInputSession(tabId, sessionId);

        // An agent tab's client reconnect may have resumed the tab's own
        // session (#5953): repaint its scrollback and say so.
        let resumedAgentSession = false;
        if (isReconnect && isAgentSession && plan.kind === "freshCreate") {
          holdOutput(sessionId);
          const repaint = await repaintIfResumed(
            xterm,
            sessionId,
            () => commandMarksRef.current?.reset(),
            signal
          );
          resumedAgentSession = repaint.resumed;
          replayEnd = repaint.replayEnd;
          takeTyped = repaint.takeTyped;
          beforeFirstOutput = repaint.beforeFirstOutput;
        }
        if (isCanceled()) return;

        // A reconnect marks where the old session ends and the new one starts
        // (#5660), below the replayed scrollback. Skipped when the agent
        // re-forwards the buffer as live output (the backend redrive): the
        // marker would land above it.
        const redriveReattached =
          plan.kind === "awaitBackendRedrive" && isBackendDrivenAgentReconnectTabId(tabId);
        if (isReconnect && !redriveReattached && !resumedAgentSession) {
          // A persistent tab back on its own session lost nothing (#7450),
          // whatever ended the session before. Its replayed screen ends on the
          // shell's prompt, so the marker goes above that prompt (#7484); a new
          // session prints a fresh prompt below the marker.
          if (persistentResumed) {
            writeMarkerAbovePrompt(xterm, resumedMarker(new Date()));
          } else {
            const marker = reconnectedMarker(
              new Date(),
              dropTransportOf(connectOverlayIdentity(config)),
              lastEndCauseRef.current
            );
            xterm.writeln(`\r\n\x1b[90m${marker}\x1b[0m`);
          }
        }
        if (isReconnect) {
          lastEndCauseRef.current = undefined;
        }

        // Push the resolved line ending to the backend BEFORE wiring onData, so
        // the session's send_input normalizes from the very first keystroke.
        // Awaited to avoid an IPC ordering race where early input on a CR/CRLF
        // connection would be sent with the backend's default (LF). This is the
        // single point every establishment path (fresh create, reattach,
        // reconnect) passes through; later setting changes are synced by the
        // effect below.
        await pushLineEnding(tabId, sessionId);

        // Auto-start per-session output logging when the connection opts in
        // (#1960). Idempotent on the backend, so reattach/reconnect paths that
        // pass through here again do not double-open the transcript.
        await pushSessionLogging(tabId, sessionId);

        // Resize-deduplication: track the last (cols, rows) sent to the PTY
        // to avoid spurious SIGWINCH signals.  Multiple rapid fit() calls
        // (slot adoption sync+RAF, ResizeObserver, visibility effect) all
        // fire xterm.onResize, but only a genuine dimension change should
        // trigger a PTY resize.  Starts at 0x0 on every path (fresh create and
        // workspace-restore alike) because the PTY's real size is unknown here,
        // so the first post-setup resize always fires once to sync the PTY with
        // the fitted grid. A same-size TIOCSWINSZ raises no SIGWINCH, so this
        // one sync is not a duplicate.
        let lastSentCols = 0;
        let lastSentRows = 0;
        // Every PTY resize goes through this sender: concurrent resize_terminal
        // invokes can be applied out of order by the backend, which would leave
        // the PTY at a stale size the dedupe above never corrects (#4841).
        // The session's output after a resize tells that the shell redrew.
        const redrawWait = createShellRedrawWait();
        // Input typed while a resize is in flight waits for it, so the shell
        // echoes it at the grid the terminal already shows (#4942).
        const sendResize = createOrderedResize(
          // Input sent just before is let the shell echo first (#4958): a
          // resize landing mid-echo makes its redraw wipe the echoed line.
          (sid, cols, rows) => {
            const echo = redrawWait.waitForInputEcho(lastSessionInputAt(sid));
            if (!echo) return resizeTerminal(sid, cols, rows);
            return echo.then(() => resizeTerminal(sid, cols, rows));
          },
          (err, r) =>
            frontendLog(
              "terminal",
              `resize → PTY ${r.cols}×${r.rows} failed tab=${tabId}: ${errorMessage(err)}`
            ),
          // Held until the resize is applied and then until the shell has
          // redrawn for it (#4958): its SIGWINCH / ConPTY repaint would
          // otherwise clobber input that arrived first.
          (sid) => {
            // Bounded by the resize itself, not the 1 s show bound: input
            // that overtook a stalled resize invoke was echoed at the old
            // width (#5025).
            const release = holdSessionInput(sid, "resize", RESIZE_INPUT_HOLD_MAX_MS);
            return () => redrawWait.releaseAfterRedraw(release);
          }
        );

        // Output batching: stage chunks and flush in a single RAF callback.
        // The staged buffer is bounded and paces the backend by xterm's write
        // callbacks (see terminalFlowControl).
        const outputFlow = createSessionOutputFlow(sessionId, (msg) =>
          frontendLog("terminal", `${msg} tab=${tabId}`)
        );
        // One slice in xterm at a time, the next from its write callback, and the
        // whole backlog at once while the page's timers are throttled (#6353).
        const outputPump = new TerminalOutputPump({
          flow: outputFlow,
          target: xterm,
          now: () => clock.monotonic(),
          hidden: () => document.hidden,
          next: () => flushOutput(),
        });
        // The pending post-write frame (scroll + refresh), one per frame.
        let scrollFrame: number | null = null;
        let rafId: number | null = null;
        // Fallback timer paired with the RAF (#2136): when a plugin protocol
        // parser is active, transformed output is pushed to the buffer from a
        // Worker `message` turn, and a `requestAnimationFrame` armed in that turn
        // is not always serviced by the WebView (no paint is scheduled for an
        // unfocused window), so the buffer would never flush. A plain timer fires
        // regardless of paint scheduling; whichever runs first flushes and clears
        // the other. The no-plugin fast path still flushes on the very next RAF.
        let flushTimer: ReturnType<typeof setTimeout> | null = null;
        // When output was first held back for the inline-image addon's lazy load
        // (`null` while not holding); bounds the hold, see flushOutput.
        let imageHoldSince: number | null = null;

        // Whether a repaint waits for xterm to take what was written before it.
        let repaintLanding = false;

        const flushOutput = () => {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          if (flushTimer !== null) {
            clock.clearTimeout(flushTimer);
            flushTimer = null;
          }
          // A repaint is about to replace the screen: see `offWindowReclaim`.
          if (!outputFlow.hasStaged || repaintLanding) return;

          // Hold the output (bounded) while the inline-image addon is still
          // loading: bytes parsed before it attaches lose their images (#4017).
          const now = clock.now();
          if (shouldHoldOutputForInlineImages(inlineImagesRef.current, imageHoldSince, now)) {
            imageHoldSince ??= now;
            flushTimer = clock.setTimeout(flushOutput, 16);
            return;
          }
          if (imageHoldSince !== null) {
            frontendLog(
              "terminal",
              `released output held ${now - imageHoldSince}ms for inline images tab=${tabId}`
            );
          }
          imageHoldSince = null;

          // xterm.js 6's SmoothScrollableElement updates its scroll range
          // during the render pass (requestAnimationFrame), which runs
          // AFTER the write callback.  Calling scrollToBottom() in the
          // write callback is too early — the scroll range still reflects
          // the old content height.  Defer to a RAF so the render pass
          // completes first and scrollToBottom() targets the correct
          // position.
          //
          // The same RAF also forces a full-viewport repaint. xterm's DOM
          // renderer only repaints rows it has marked dirty; during rapid
          // scrolling output — e.g. Windows ConPTY redrawing a `git status`
          // with many untracked files — WebView2/WebKit can leave rows painted
          // at stale vertical positions, so a later prompt line appears spliced
          // into earlier output until a resize forces a full re-render (#1849).
          // Refreshing every visible row after each flush makes the paint
          // deterministic without a manual resize, mirroring the #1823 fit+
          // refresh fix. The range is bounded by the viewport height (the same
          // rows a scroll already repaints), so it stays cheap on high-
          // throughput output. Runs regardless of scroll position so stale rows
          // are corrected even when the user has scrolled up.
          //
          // Skip it while the WebGL renderer is active (#2107): WebGL repaints
          // its whole canvas each frame and never exhibits the #1849 stale-row
          // bug, so the forced refresh is pure overhead there. The ref flips
          // back to false on WebGL context loss, so the refresh resumes for the
          // DOM fallback path.
          // Decide whether to keep the view pinned to the bottom from the LIVE
          // buffer position captured *before* this write grows it — not from the
          // event-driven `userScrolledUpRef`. That ref can be wrong at this
          // moment: a programmatic scroll (the test bridge's `scroll_terminal`, a
          // wheel gesture routed through `scrollLines`) may not have fired
          // `onScroll` yet, and on WebKit an `onScroll` can fire mid-write
          // transiently reporting `viewportY == baseY`. Either desyncs the ref and
          // yanks a scrolled-up viewport to the bottom on new output (#2682).
          // Reading the buffer here is authoritative and race-free.
          const preWriteBuf = xterm.buffer.active;
          const stickToBottom = preWriteBuf.viewportY >= preWriteBuf.baseY;

          // Re-check the live buffer when the deferred scroll actually runs.
          // Between the pre-write snapshot and this frame lie xterm's async parse
          // and a full animation frame (long on a throttled WebKit view): a user
          // who scrolls up in that window has moved `viewportY` off `baseY`, and
          // xterm itself stops following (it keeps `ydisp` while the user is
          // scrolled up). Acting on the stale snapshot alone would yank them back
          // to the bottom (#4851). Writes never move `viewportY` off `baseY` on
          // their own, so a gap here means the user left the bottom.
          const afterWrite = () => {
            // Slices parsed within one frame share it.
            if (scrollFrame !== null) return;
            scrollFrame = requestAnimationFrame(() => {
              scrollFrame = null;
              // Torn down before this frame: the xterm is disposed and its
              // renderer gone, so scrolling would throw (#5464).
              if (signal.aborted) return;
              const liveBuf = xterm.buffer.active;
              if (stickToBottom && liveBuf.viewportY >= liveBuf.baseY) {
                xterm.scrollToBottom();
              }
              if (!webglRendererActiveRef.current) {
                xterm.refresh(0, Math.max(0, xterm.rows - 1));
              }
            });
          };

          // The next slice; nothing while one is still in xterm — its write
          // callback comes back here.
          const result = outputPump.pump(afterWrite);
          if (typeof result === "object") {
            // xterm refused the write (its own overflow guard): keep the bytes
            // and retry on the next tick instead of throwing every frame.
            frontendLog(
              "terminal",
              `xterm write deferred tab=${tabId}: ${errorMessage(result.error)}`
            );
            flushTimer = clock.setTimeout(flushOutput, 16);
          }
        };

        // Notify sandboxed frontend-plugin protocol parsers that this session
        // started (#1998), so a parser can reset any per-session state before
        // output begins flowing.
        sandboxNotifySessionStart(sessionId);

        // Schedule a batched flush on the next animation frame, with a timer
        // fallback so output still flushes when RAF is starved (#2136 — see the
        // note on `flushTimer`). Both are cleared in flushOutput.
        const scheduleFlush = () => {
          if (rafId === null) {
            rafId = requestAnimationFrame(flushOutput);
          }
          if (flushTimer === null) {
            flushTimer = clock.setTimeout(flushOutput, 16);
          }
        };

        // Initial command (workspace launch): send it once the session is
        // actually READY rather than after a fixed 200 ms guess. The
        // primary signal is the FIRST output chunk for THIS session — that proves
        // the backend/PTY is live and accepting input. A bounded fallback timer
        // (INITIAL_COMMAND_FALLBACK_MS) guarantees the command is never silently
        // dropped for a backend that emits no early output; whichever of
        // first-output / fallback fires first wins, and the `sent` guard makes it
        // exactly-once. Both the timer and the output subscription are torn down
        // in cleanupRef, so we never send into a torn-down or replaced session.
        const initialCommandText =
          initialCommand && !initialSessionIdRef.current ? initialCommand : null;
        let initialCommandSent = false;
        let initialCommandTimer: ReturnType<typeof setTimeout> | null = null;
        const sendInitialCommand = () => {
          if (initialCommandText === null || initialCommandSent) return;
          initialCommandSent = true;
          if (initialCommandTimer !== null) {
            clock.clearTimeout(initialCommandTimer);
            initialCommandTimer = null;
          }
          void sendInputDetached(sessionId, initialCommandText + "\n", "initial command");
        };

        // Live output that arrives while a repaint of this already subscribed
        // tab is being read; shown after it (#5990). Only the latest repaint
        // counts: `repaintRun` tells a superseded one to leave the tab alone.
        // Who waits for what has arrived (#6070) keeps their place in it.
        let outputDuringRepaint: (OutputChunk | (() => void))[] | null = null;
        let repaintRun = 0;
        // Grows with everything that arrives; a repaint is such a thing.
        let arrived = 0;

        const showOutput = (data: Uint8Array) => {
          redrawWait.notifyOutput();
          // First output chunk for this session is our readiness signal for the
          // workspace-launch initial command. Idempotent via the guard.
          sendInitialCommand();
          // Frontend-plugin protocol parsers now run in a sandbox worker (#2136),
          // so applying them is asynchronous. FAST PATH: when no parser is
          // registered (the default-off common case) and this session has no
          // in-flight sandbox work, push the raw bytes synchronously — byte-exact,
          // identical to the pre-sandbox path. Otherwise route the chunk through
          // the sandbox host, which returns the (possibly transformed) bytes in
          // arrival order via the callback.
          if (!sandboxHasParsers() && !sandboxSessionPending(sessionId)) {
            outputFlow.push(data);
            scheduleFlush();
            return;
          }
          enqueueSandboxTransform(sessionId, data, (out) => {
            outputFlow.push(out);
            scheduleFlush();
          });
        };
        const receiveOutput = (data: Uint8Array, position: OutputPosition) => {
          if (outputDuringRepaint) {
            outputDuringRepaint.push({ data, position });
            return;
          }
          const fresh = afterReplay(data, position, replayEnd);
          if (!fresh) return;
          beforeFirstOutput?.();
          beforeFirstOutput = null;
          showOutput(fresh);
        };
        /** End the repaint in progress, if any, and show what waited for it. */
        const endRepaint = () => {
          repaintRun += 1;
          repaintLanding = false;
          if (outputFlow.hasStaged) scheduleFlush();
          const held = outputDuringRepaint ?? [];
          outputDuringRepaint = null;
          for (const item of held) {
            if (typeof item === "function") callWaiter(item);
            else receiveOutput(item.data, item.position);
          }
        };
        // Who waits for what a protocol parser has.
        const waitingForParser = new Set<() => void>();
        /** Call `then` when xterm has all that arrived by now; see `PromptReader`. */
        const whenOutputShown = (then: () => void) => {
          const staged = () => {
            if (!waitingForParser.delete(staged)) return;
            outputFlow.whenShown(then);
            // Now: a background window serves no frames.
            flushOutput();
          };
          if (outputDuringRepaint) {
            outputDuringRepaint.push(() => whenOutputShown(then));
            return;
          }
          waitingForParser.add(staged);
          if (!enqueueSandboxMarker(sessionId, staged)) staged();
        };
        const unregisterPrompt = registerTerminalPrompt(tabId, {
          // What the screen shows, and whether the PTY reads with echo off (#6014).
          // Answered in the order asked (#9048). Called in the same guard as the
          // reader itself (#6073): what it throws is logged, and goes no further.
          read: screenPromptReader(
            whenOutputShown,
            () => textBeforeCursor(xterm.buffer.active),
            () => sessionInputHidden(sessionId),
            callWaiter
          ),
          arrived: () => arrived,
          pin: () => {
            const seen = arrived;
            // Moves with the line. On the alternate screen, which does not scroll, a
            // prompt in the same place may be another one.
            const marker =
              xterm.buffer.active.type === "normal" ? xterm.registerMarker(0) : undefined;
            const line = () => xterm.buffer.active.baseY + xterm.buffer.active.cursorY;
            return {
              holds: () =>
                marker
                  ? xterm.buffer.active.type === "normal" && marker.line === line()
                  : seen === arrived,
              dispose: () => marker?.dispose(),
            };
          },
        });

        // What came since the repaint began, then the live stream.
        for (const { data, position } of takeHeldOutput()) receiveOutput(data, position);
        // Subscribe to output events via singleton dispatcher (O(1) routing)
        const unsubOutput = terminalDispatcher.subscribeOutput(sessionId, (data, position) => {
          arrived += 1;
          receiveOutput(data, position);
        });

        // Subscribe to exit events via singleton dispatcher
        frontendLog("disconnect", `subscribed exit for session=${sessionId} tab=${tabId}`);
        // The stream the tab re-attached to: an exit of an older one does not end
        // it (#6032), also when its snapshot was empty (#6110). Once output of a
        // newer one arrived, the dispatcher knows it too.
        const shownStream = () => Math.max(replayEnd.epoch, snapshotEpoch);
        const unsubExit = terminalDispatcher.subscribeExit(
          sessionId,
          (exitCode, endCause) => {
            // Output that waits for a repaint comes before the end line, and the
            // repaint must not wipe that line (#5990).
            endRepaint();
            // Classify why the session ended so the disconnect overlay can tailor
            // its wording (#1121). A user-initiated kill (e.g. from the Open
            // Connections panel) was tagged beforehand; otherwise exit code 0 is a
            // clean exit and anything else (or an unknown code) is a dropped/failed
            // session.
            const store = useAppStore.getState();
            // A user agent Disconnect ended the tab at the backend first (#5959).
            const wasKilled =
              store.consumeSessionKilled(sessionId) || sessionEndedByUser(tabId, agentId);
            const reason = classifyExitReason({ wasKilled, exitCode });
            frontendLog(
              "disconnect",
              `terminal-exit fired session=${sessionId} tab=${tabId} code=${exitCode} reason=${reason} cause=${endCause}`
            );
            // A dropped link is not a process exit (#5619): a serial unplug or a
            // network drop writes a timed "connection lost" line instead.
            const transport = dropTransportOf(connectOverlayIdentity(config));
            const exitLabel = sessionEndSeparator({
              transport,
              exitCode,
              reason,
              at: new Date(),
              endCause,
            });
            // Remembered for the next reconnect's marker (#7077).
            lastEndCauseRef.current = disconnectCauseOf({
              transport,
              exit: { code: exitCode, reason },
              endCause,
            });
            // Staged behind the output still waiting for its flush, so the exit
            // line is always written after the session's last output (#5955).
            // Output a protocol parser still holds queues first (#5965).
            const exitBytes = textEncoder.encode(`\r\n\x1b[90m${exitLabel}\x1b[0m\r\n`);
            if (!enqueueSandboxPassthrough(sessionId, exitBytes)) {
              outputFlow.push(exitBytes);
              flushOutput();
            }
            // Notify sandboxed frontend-plugin protocol parsers the session ended (#1998).
            sandboxNotifySessionEnd(sessionId);
            sessionIdRef.current = null;
            setTerminalInputSession(tabId, null);
            unregisterSession(tabId);
            store.setTerminalExited(tabId, { code: exitCode, reason }, endCause);
            const persistent = Boolean(persistentConnectionIdRef.current);
            const marks = commandMarksRef.current;
            // Once xterm parsed the output written so far, so the `C` mark of a
            // typed `exit` is counted (#6992).
            xterm.write("", () => {
              // Whether the shell ended at its prompt with its last command's
              // status, read before the session's activity is forgotten (#6992).
              const shellEnd = marks?.shellEndState() ?? null;
              // A restarted shell must prove again that it reports running
              // commands before an idle prompt closes without asking (#6751).
              marks?.endSession();
              // A shell ended on purpose (`exit`, Ctrl+D) closes its tab (#6751).
              // Deferred: the tab unmounts this terminal, so not from inside its
              // handler.
              const exitFacts = {
                connectionType: config.type,
                persistent,
                exitCode,
                reason,
                endCause,
                shellEnd,
                // A shell that ended at once never started: kept (#8846).
                uptimeMs: sessionUptimeAtExit(tabId),
              };
              clock.setTimeout(() => closeTabAfterShellExit(tabId, exitFacts), 0);
            });
          },
          shownStream
        );

        // Send user input to backend
        // What the terminal itself sends (focus reports, query replies) is no
        // keystroke and is not recorded (#5818).
        const userInput = trackUserInput(xterm);
        const readPrompt: PromptReader = (then) => readTerminalPrompt(tabId, then);
        // A key the paused terminal does not send says so (#9117): the pane
        // notice pulses and the screen reader hears it. Only the user's keys:
        // the terminal's own replies go nowhere quietly.
        const dropTyped = (reason: InputPauseReason, fromUser: boolean) => {
          if (fromUser) nudgeInputPaused(tabId, reason, terminalElRef.current);
        };
        const sendTyped = (data: string, fromUser = true) => {
          // The one input rule (#9117, inputReady.ts). Taken over by another
          // desktop (single-attach) or window (#3368): never send it input until
          // the user explicitly reclaims it. The backend drops it too; this
          // keeps the evicted view inert.
          const paused = inputPauseReason(tabId, sessionIdRef.current);
          if (paused === "evicted") {
            dropTyped(paused, fromUser);
            return;
          }
          lastInputTimeRef.current = clock.now();
          const store = useAppStore.getState();
          // Broadcast fan-out (#1955): when this terminal is the active
          // broadcast source, mirror typed input to every connected target
          // session instead of only this one. The source tab is included in the
          // target set. The terminal's own replies and focus reports go to the
          // source session only (#7760).
          // Non-source terminals and the inactive state fall through to the
          // normal single-session path below. Context-menu/native paste flows
          // through onData and is broadcast here; keyboard-shortcut paste is
          // preventDefault'd and broadcast in pasteToTerminal instead (#1981).
          const bcView = currentBroadcastView();
          if (bcView.active && bcView.sourceTabId === tabId) {
            const targets = store
              .getBroadcastTargetTabIds()
              .map((targetTabId) => ({ tabId: targetTabId, sessionId: getSessionId(targetTabId) }));
            // Fire-and-forget, dispatched in parallel; line-ending translation
            // happens in the backend send_input choke point.
            fanOutBroadcastInput(data, fromUser, sessionIdRef.current, targets, {
              send: (sessionId, input, label) => void sendInputDetached(sessionId, input, label),
              echo: echoLocalInput,
            });
            // Tap the input stream for recording (#1674) once, for the source's
            // keystrokes only. No-op unless this terminal is recorded.
            if (fromUser) store.recordInput(tabId, data, readPrompt);
          } else if (sessionIdRef.current && paused === null) {
            // Line-ending translation (Enter / paste) happens in the backend
            // send_input choke point using the session's configured ending.
            // xterm also emits focus reports and query replies here, which can
            // race a closing session (#5384): never leave them unhandled.
            void sendInputDetached(sessionIdRef.current, data, "typed input");
            // Local echo of a serial tab (#7110): only keystrokes, never the
            // terminal's own replies.
            if (fromUser) echoLocalInput(tabId, data);
            // Tap the input stream for recording (#1674). Typed bytes flow to the
            // PTY here (a paste goes through pasteToTerminal), so this captures
            // input only. No-op unless this terminal is recorded.
            if (fromUser) store.recordInput(tabId, data, readPrompt);
          } else {
            // No live session (reconnecting, ended, lost): the key is not sent.
            dropTyped(paused ?? "ended", fromUser);
          }
        };
        // Local echo (#7110): start from the connection's setting, and let the
        // send paths (typing here, paste in the registry) write to this screen.
        seedLocalEcho(tabId, config);
        const offLocalEcho = isSerialConfig(config)
          ? registerLocalEchoTarget(tabId, (text) => xterm.write(text))
          : null;
        // Without xterm's user-input event, tell replies by their shape (#7760).
        const onDataDisposable = xterm.onData((data) =>
          sendTyped(data, userInput.known ? userInput.take() : !looksLikeTerminalReply(data))
        );
        takeTyped().forEach((data) => sendTyped(data));

        // Send resize events after fit — deduplicated to avoid SIGWINCH storms.
        // Multiple fit() calls from TerminalSlot (sync+RAF), ResizeObserver,
        // and the visibility effect can fire in rapid succession; only emit
        // resizeTerminal when the dimensions actually changed.
        const onResizeDisposable = xterm.onResize(({ cols, rows }) => {
          if (sessionIdRef.current && (cols !== lastSentCols || rows !== lastSentRows)) {
            lastSentCols = cols;
            lastSentRows = rows;
            frontendLog("terminal", `resize → PTY ${cols}×${rows} tab=${tabId}`);
            sendResize(sessionIdRef.current, cols, rows);
          }
        });

        // After an explicit Reclaim (region `evicted → connected`) the PTY
        // still has the size the other desktop gave it — re-assert this
        // terminal's dimensions so the replayed + live output lays out correctly.
        let wasEvicted = isTabEvicted(tabId);
        const offReclaimResize = onSessionView((next) => {
          const status = next[tabId]?.status;
          if (wasEvicted && status === "connected" && sessionIdRef.current) {
            lastSentCols = xterm.cols;
            lastSentRows = xterm.rows;
            sendResize(sessionIdRef.current, xterm.cols, xterm.rows);
          }
          wasEvicted = status === "evicted";
        });

        // An agent that reopened this tab's serial port in place (#7394) leaves
        // the terminal as it was: mark the gap with a divider (#7484), after
        // the output that came before it.
        const offReopenDivider = watchAgentInPlaceReopen(tabId, (line) => {
          // Behind what xterm has not parsed yet: it gets the backlog a slice at
          // a time (#6353).
          outputFlow.whenShown(() => xterm.writeln(line));
          flushOutput();
        });

        // #3368: while another window controls the session, its output is
        // emitted only to that window, so this view goes stale. When
        // this window controls the session again (explicit Reclaim, or the other
        // window closed and released it), repaint from the backend ring buffer and
        // re-assert this terminal's size (the other window sized the PTY).
        let wasWindowEvicted = useAppStore.getState().isSessionWindowEvicted(sessionIdRef.current);
        const offWindowReclaim = useAppStore.subscribe((state) => {
          const sid = sessionIdRef.current;
          const nowEvicted = state.isSessionWindowEvicted(sid);
          const regained = wasWindowEvicted && !nowEvicted;
          wasWindowEvicted = nowEvicted;
          if (!regained || !sid) return;
          frontendLog("multi_window", `window regained session ${sid}; repainting tab=${tabId}`);
          lastSentCols = xterm.cols;
          lastSentRows = xterm.rows;
          sendResize(sid, xterm.cols, xterm.rows);
          // Output that arrives meanwhile is shown after the repaint (#5990):
          // the reset would wipe what the snapshot does not hold.
          outputDuringRepaint ??= [];
          arrived += 1;
          repaintRun += 1;
          const run = repaintRun;
          replaySessionScrollback(sid)
            .then(async ({ data: buffer, ...end }) => {
              if (run !== repaintRun || isCanceled()) return;
              if (sessionIdRef.current !== sid || buffer.length === 0) return;
              // All received before the repaint began is in it too, so none of it
              // may reach the screen after the reset (#6003): what xterm has
              // lands first, what it does not have yet (staged, in a parser) is dropped.
              repaintLanding = true;
              await new Promise<void>((resolve) => xterm.write("", resolve));
              if (run !== repaintRun || isCanceled()) return;
              // The raw ring buffer carries the OSC 133 marks: reset the tracker
              // with the terminal so they are rebuilt, not duplicated (#3420).
              commandMarksRef.current?.reset();
              xterm.reset();
              outputFlow.discardStaged();
              discardSandboxSession(sid);
              // It shows what was dropped: who waited for that waits for this.
              outputDuringRepaint?.unshift(...waitingForParser);
              writeAllSliced(xterm, buffer, outputFlow.repainting(buffer.length));
              replayEnd = end;
              beforeFirstOutput = null;
            })
            .catch((err) =>
              frontendLog(
                "multi_window",
                `Failed to repaint reclaimed session ${sid}: ${errorMessage(err)}`
              )
            )
            .finally(() => {
              if (run === repaintRun && !isCanceled()) endRepaint();
            });
        });

        // Initial resize after connection.  The ResizeObserver may have
        // already fitted xterm to the correct dimensions while the async
        // createTerminal() was in-flight — but at that point sessionIdRef
        // was still null, so the resize was never sent to the backend PTY.
        // The PTY's size is unknown at this point (backends spawn at their
        // own default), so lastSent starts at 0x0 and this sync fires once
        // unless an onResize above already pushed the current dims. A parked
        // container is not fitted (it would send 2x1, #5025).
        try {
          fitIfSafe(terminalElRef.current, fitAddon);
        } catch (err) {
          // Once per connect; the ResizeObserver re-fits once the container is sized.
          frontendLog("terminal", `post-connect fit failed tab=${tabId}: ${errorMessage(err)}`);
        }
        if (xterm.cols !== lastSentCols || xterm.rows !== lastSentRows) {
          lastSentCols = xterm.cols;
          lastSentRows = xterm.rows;
          frontendLog(
            "terminal",
            `resize (post-setup) → PTY ${xterm.cols}×${xterm.rows} tab=${tabId}`
          );
          sendResize(sessionId, xterm.cols, xterm.rows);
        }

        // Arm the initial-command fallback (used by workspace launch). If no
        // output chunk has arrived within INITIAL_COMMAND_FALLBACK_MS the command
        // is sent anyway so it is never silently dropped. Cleared in
        // cleanupRef and by sendInitialCommand once the first chunk fires.
        if (initialCommandText !== null) {
          initialCommandTimer = clock.setTimeout(sendInitialCommand, INITIAL_COMMAND_FALLBACK_MS);
        }

        cleanupRef.current = () => {
          unsubOutput();
          unregisterPrompt();
          // No more output will arrive to end a redraw wait: release its input.
          redrawWait.releaseAll();
          unsubExit();
          // Cancel the pending initial-command fallback and block any further
          // send — the session is being torn down or replaced, so the command
          // must never land in a dead/wrong session. Unsubscribing
          // output above already stops the first-output path.
          initialCommandSent = true;
          if (initialCommandTimer !== null) {
            clock.clearTimeout(initialCommandTimer);
            initialCommandTimer = null;
          }
          // Cancel pending RAF and flush remaining buffered output
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          flushOutput();
          // Hand xterm whatever the backlog limit held back, then never leave
          // the backend paused behind a terminal that is going away.
          const rest = outputFlow.takeBatch(true);
          if (rest) {
            try {
              xterm.write(rest);
            } catch {
              // Teardown: xterm is past its own overflow guard or already being
              // disposed; the bytes have nowhere to go and the tab is closing.
            }
          }
          outputFlow.dispose();
          // Drop any still-in-flight sandbox transforms for this session — the
          // tab is going away, so losing a few final transformed chunks is
          // acceptable and avoids awaiting the worker in a sync cleanup (#2136).
          discardSandboxSession(sessionId);
          onDataDisposable.dispose();
          offLocalEcho?.();
          userInput.dispose();
          onResizeDisposable.dispose();
          offReclaimResize();
          offReopenDivider();
          offWindowReclaim();
          if (sessionIdRef.current) {
            // Session torn down while still live (tab closed/reconnecting) —
            // the exit handler never fired, so notify parsers here (#1998).
            sandboxNotifySessionEnd(sessionId);
            // Defer the teardown to a microtask so React StrictMode's rapid
            // unmount→remount (or any same-tick effect re-run) can cancel it, via
            // the token flipped in setupTerminal above, before the backend
            // session is destroyed. Deterministic ordering, not a 50ms guess.
            const sid = sessionIdRef.current;
            sessionIdRef.current = null;
            setTerminalInputSession(tabId, null);
            const token = { cancelled: false };
            pendingCloseRef.current = token;
            queueMicrotask(() => {
              // Cancelled by a remount's setupTerminal — the session is still
              // mounted; leave it alone.
              if (token.cancelled) return;
              if (pendingCloseRef.current === token) pendingCloseRef.current = null;
              if (persistentConnectionId) {
                // Detach from persistent session — backend process keeps running.
                fireAndForget(
                  detachPersistentTab(sid, tabId),
                  `detach persistent tab ${tabId} on teardown`
                );
              } else {
                // Multi-window (#1900): if this session is being re-parented to
                // another window, the destination adopts it — do NOT close the
                // backend session. Consume the moving flag once.
                if (useAppStore.getState().isSessionMoving(sid)) {
                  useAppStore.getState().clearMovingSession(sid);
                  return;
                }
                if (agentId) {
                  // Tells the user when the agent did not confirm the close
                  // (#7410) and refreshes its list (#5907).
                  void closeAgentTabSession(sid, agentId);
                } else {
                  fireAndForget(closeTerminal(sid), `close session ${sid} on teardown`);
                }
              }
            });
          }
        };
      } catch (err) {
        // Unexpected error outside the connection loop (e.g. subscription setup).
        outputHold.current?.release();
        const store = useAppStore.getState();
        store.setTerminalConnecting(tabId, false);
        store.setTerminalAutoRetrying(tabId, 0);
        store.setTerminalSpawnError(tabId, errorMessage(err));
      }
    },
    // initialSessionIdRef and initialCommand are intentionally excluded: they are
    // captured at mount time and must not trigger re-setup when the store writes
    // the session ID back after creation (which would blank the terminal).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, tabId, getSessionId, registerSession, unregisterSession]
  );

  // Resolve the effective highlighting state for this terminal and apply it to
  // the engine. Folds the global config, the per-connection override, and the
  // runtime per-session toggle together; when the result is enabled the engine
  // compiles the active rules, otherwise it drops all decorations. Both
  // `enable` and `disable` are idempotent, so this is safe to call repeatedly.
  const applyHighlighting = useCallback(
    (engine: SyntaxHighlightingEngine) => {
      const state = useAppStore.getState();
      const resolved = resolveHighlightingConfig(
        currentSettingsView().syntaxHighlighting,
        state.tabTerminalOptions[tabId]?.syntaxHighlighting
      );
      const sessionId = sessionIdRef.current;
      // The per-session toggle (set by the status-bar quick action, #1704)
      // overrides the resolved on/off state for a single live session; a missing
      // entry means "follow the resolved config".
      const sessionOverride = sessionId ? state.sessionHighlighting[sessionId] : undefined;
      const enabled = sessionOverride ?? resolved.enabled;
      if (enabled) {
        engine.enable(resolveActiveRules(resolved));
      } else {
        engine.disable();
      }
    },
    [tabId]
  );

  // Create the terminal element, xterm instance, and register
  useEffect(() => {
    // Track whether this effect invocation is still active. In React StrictMode,
    // the effect runs twice (mount → unmount → mount). Aborting the controller in
    // cleanup prevents a stale async setupTerminal from overwriting the session
    // created by the second mount (which would send input to the wrong backend
    // session), and — unlike a bare boolean — lets the backend reconnect waits
    // cancel promptly off the `abort` event instead of polling a flag.
    const connectAbort = new AbortController();

    // Unique connect id for THIS effect run's connect attempt. Keyed by the
    // retry generation so an overlapping retry/reconnect (which re-runs the
    // effect via the retryCount dep) gets a distinct id. The cleanup below
    // cancels only this id, so a stale cleanup can never abort a newer
    // attempt's in-flight handshake (#1125).
    const connectId = `${tabId}:${retryCount}`;

    // Capture the in-flight connect-id set for the cleanup below. The ref's
    // `.current` identity is stable for the tab's lifetime (it is never
    // reassigned, only mutated), so this local is the same Set the connect loop
    // adds/removes ids on — and reading it in cleanup avoids the
    // react-hooks/exhaustive-deps stale-ref warning.
    const inFlightConnects = connectInFlightRef.current;

    // Create an imperative DOM element for xterm (not managed by React rendering)
    const el = document.createElement("div");
    el.style.position = "absolute";
    el.style.inset = "0";
    // A notice pinned to the top of the slot (the session-end strip, the
    // reconnect strip, the view-mode banner) pushes the terminal down instead
    // of covering its first rows (#5908): the slot publishes the notice's
    // height as this inset, 0px when none. The open search bar does the same
    // (#6621). The ResizeObserver re-fits.
    el.style.top = `calc(var(${TOP_NOTICE_INSET_VAR}) + var(${SEARCH_BAR_RESERVE_VAR}, 0px))`;
    el.style.overflow = "hidden";
    // Expose which renderer is live for diagnostics (#2078). A renderer
    // regression shows up as a blank/garbled terminal, so surfacing whether the
    // GPU (webgl) or DOM path is active — in the DOM, readable in DevTools and by
    // the system-test bridge — makes "did WebGL init or fall back?" observable in
    // the field. Set to the final value once the addon is (or isn't) loaded below.
    el.dataset.terminalRenderer = "dom";
    el.setAttribute("data-testid", `terminal-renderer-${tabId}`);
    terminalElRef.current = el;

    // Inner viewport that hosts xterm. In horizontal-scroll mode this becomes the
    // horizontal scroll container, inset on the right by the gutter width (CSS), so
    // the reserved scrollbar gutter never overlaps content. xterm opens into this
    // element; FitAddon reads its width and so accounts for the gutter automatically.
    const scrollViewport = document.createElement("div");
    scrollViewport.className = "terminal-scroll-viewport";
    el.appendChild(scrollViewport);
    scrollViewportRef.current = scrollViewport;

    // Fixed gutter on the right that holds our own vertical scrollbar thumb. Hidden
    // unless horizontal-scroll mode is active (see the horizontal-scrolling effect).
    const gutter = document.createElement("div");
    gutter.className = "terminal-vscroll-gutter";
    const thumb = document.createElement("div");
    thumb.className = "terminal-vscroll-thumb";
    gutter.appendChild(thumb);
    el.appendChild(gutter);
    gutterRef.current = gutter;
    thumbRef.current = thumb;

    // Hidden probe that measures the horizontal bar the engine really lays out,
    // so the horizontal-scroll bottom reserve follows it (#5280, hscrollBar.ts).
    const hscrollProbe = createHscrollProbe();
    el.appendChild(hscrollProbe);
    hscrollProbeRef.current = hscrollProbe;

    // Park the element so xterm.open() has a DOM parent
    parkingRef.current?.appendChild(el);

    const appSettings = currentEffectiveSettings();
    const tabOpts = useAppStore.getState().tabTerminalOptions[tabId];
    // A session-only text size from Cmd/Ctrl + = / - (#6754) comes first.
    const baseFontSize =
      useAppStore.getState().tabTextSize[tabId] ??
      tabOpts?.fontSize ??
      appSettings.fontSize ??
      DEFAULT_FONT_SIZE;
    const xterm = new XTerm({
      theme: getXtermTheme(),
      fontFamily: terminalFontFamily(tabOpts?.fontFamily || appSettings.fontFamily),
      fontSize: baseFontSize,
      lineHeight: terminalLineHeight(tabOpts?.lineHeight ?? appSettings.lineHeight),
      scrollback: tabOpts?.scrollbackBuffer ?? appSettings.scrollbackBuffer ?? DEFAULT_SCROLLBACK,
      cursorBlink: tabOpts?.cursorBlink ?? appSettings.cursorBlink ?? DEFAULT_CURSOR_BLINK,
      cursorStyle: tabOpts?.cursorStyle ?? appSettings.cursorStyle ?? DEFAULT_CURSOR_STYLE,
      // Opt-in screen-reader mode (#2071): mirrors output into a live region for
      // assistive technology. Off by default (adds rendering overhead).
      screenReaderMode: appSettings.screenReaderMode ?? false,
      // ANSI text readability floor, enforced per cell at render time (#5309);
      // raised by Settings ▸ Accessibility ▸ Stronger terminal contrast (#6550)
      // and by a high-contrast theme (#6636).
      minimumContrastRatio: terminalMinContrastRatio(
        appSettings.strongerTerminalContrast,
        isHighContrastThemeActive()
      ),
      // Option+drag selects text on macOS while a program has mouse reporting
      // on (#8831), as Shift+drag does elsewhere. Only Option+click changes:
      // Option+key still types its character (German "@" is Option+L).
      macOptionClickForcesSelection: true,
      allowProposedApi: true,
    });
    // OSC 8 hyperlinks (#7759): without a linkHandler xterm opens them with a
    // native confirm() and window.open(), skipping the scheme allowlist below.
    // This handler routes them through safeOpenExternal and, when the link text
    // is not its target, asks first with the real target.
    // File paths and OSC 8 file:// links (#8834) open in termiHub's editor, a
    // folder in the file browser; an SSH or agent tab's through its session
    // (#8872). The context is read at hover time.
    const pathLinkContext = () =>
      pathLinkContextFor(tabId, configRef.current, sessionIdRef.current);
    xterm.options.linkHandler = createTerminalLinkHandler(xterm, tabId, pathLinkContext);
    // Runs before xterm's own OSC 8 handler: a link that may not open (another
    // host's file://, an unknown scheme) stays plain text.
    const osc8FilterDisposable = xterm.parser.registerOscHandler(
      8,
      createOsc8LinkFilter(tabId, pathLinkContext)
    );
    const pathLinksDisposable = xterm.registerLinkProvider(
      createTerminalPathLinkProvider(xterm, tabId, pathLinkContext)
    );

    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);

    const unicode11Addon = new Unicode11Addon();
    xterm.loadAddon(unicode11Addon);
    // Unicode 11 widths by default; the experimental "Combine emoji" setting
    // switches to grapheme-cluster widths instead (#4177, unicodeWidth.ts).
    applyCombineEmoji(xterm, appSettings.combineEmoji === true);

    // Count and highlight past the addon's default 1,000 matches (#9457).
    const searchAddon = new SearchAddon({ highlightLimit: TERMINAL_SEARCH_HIGHLIGHT_LIMIT });
    xterm.loadAddon(searchAddon);
    registerSearchAddon(tabId, searchAddon);

    const serializeAddon = new SerializeAddon();
    xterm.loadAddon(serializeAddon);

    // Clickable web links. URLs in terminal output open on Cmd/Ctrl+click
    // (#8494) through the app's scheme-allowlisted external-open path
    // (safeOpenExternal) — never a raw OS opener — so a link can only
    // ever hand an http/https/mailto URL to the OS handler. The addon never
    // opens anything itself; it only surfaces the clicked URI to this handler.
    const webLinks = createWebLinkCallbacks(xterm, tabId);
    const webLinksAddon = new WebLinksAddon(webLinks.activate, webLinks.options);
    xterm.loadAddon(webLinksAddon);

    xterm.open(scrollViewport);

    // Suppress xterm's own native-paste route so the ONLY paste path is
    // termiHub's pasteToTerminal() (#2595). xterm registers a `paste` listener on
    // its internal helper <textarea> (and on its root element) that reads the
    // clipboard directly and emits the text as terminal input via onData. On
    // Windows/WebView2 (and over RDP) a single right-click injects a *native*
    // paste event into that focused textarea, so the clipboard is inserted TWICE:
    // once by termiHub's own right-click quick action (handleQuickAction →
    // pasteToTerminal, debounced + in-flight-guarded) and once by this native
    // xterm path, which bypasses both guards and is never logged. Ctrl+V is
    // already immune because attachCustomKeyEventHandler preventDefaults the key
    // event so no native paste ever fires; that same treatment simply was never
    // extended to right-click/native paste. A capture-phase listener on the
    // textarea runs before xterm's own (bubble-phase) handler; preventDefault
    // alone does not stop xterm (it reads clipboardData itself), so
    // stopImmediatePropagation is required to keep xterm's same-node and
    // root-element handlers from firing. All deliberate paste routes still work
    // because none dispatch a DOM paste event: Ctrl+V (preventDefaulted +
    // routed), the right-click quick action, and the context-menu "Paste" item
    // all call pasteToTerminal() directly. A middle-click's native
    // primary-selection paste (Linux) is taken by the mouse clipboard below and
    // re-routed through pasteToTerminal() before being suppressed (#6755).
    const xtermTextarea: HTMLTextAreaElement | null =
      xterm.textarea ?? xterm.element?.querySelector("textarea") ?? null;

    // Copy on select and middle-click paste in the terminal body (#6755). Both
    // yield to a program with mouse reporting on, like right-click (#3801).
    const mouseClipboard = xterm.element
      ? attachTerminalMouseClipboard(xterm.element, {
          platform: getPlatform(),
          getSettings: () => currentSettingsView(),
          isMouseReportingActive: () => xterm.modes.mouseTrackingMode !== "none",
          getSelection: () => xterm.getSelection() || undefined,
          copySelection: (text) =>
            void copyTerminalSelection(text, {
              writeClipboard: writeClipboardText,
              // Keep the selection so the user still sees what was copied.
              clearSelection: () => {},
              reportError: reportCopySelectionFailure,
            }),
          paste: (text) => void pasteToTerminal(tabId, text),
        })
      : null;

    const suppressNativePaste = (e: ClipboardEvent) => {
      mouseClipboard?.takeNativePaste(e);
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    xtermTextarea?.addEventListener("paste", suppressNativePaste, true);

    // Tag xterm's hidden input so the system-test bridge can key this terminal
    // directly — e.g. Enter in view mode reconnecting the tab (MT-SSH-25, #7439);
    // xterm only handles keydown on this textarea. Rendered per tab as
    // data-testid={`terminal-input-${tabId}`} so split panes stay addressable.
    xtermTextarea?.setAttribute("data-testid", `terminal-input-${tabId}`);
    labelTerminalInput(xterm, titleRef.current);
    // A row height change (text size, font, pixel ratio) re-aligns xterm's
    // scroll area, so the next wheel tick or scroll call moves from the right
    // row (#8515).
    const scrollAreaAlign = keepScrollAreaAligned(xterm);
    // Name the way out (Cmd/Ctrl+F6) on every focus, and show it once (#8497).
    const stopLeaveHint = wireTerminalLeaveHint(xterm, tabId);
    // The first time a program here turns mouse reporting on, say how to
    // select and open the menu anyway (#8831).
    const stopMouseModeHint = wireTerminalMouseModeHint(xterm, tabId);
    // Mark the tab while it is not shown and prints output or rings (#8360);
    // a bell also flashes the shown terminal and asks an unfocused window for
    // attention, per Settings ▸ Terminal ▸ Bell (#8495).
    // In screen-reader mode the shown terminal's bell is also spoken (#9458).
    const bellFlash = createBellFlash(el, tabId);
    const activityWatch = watchTabActivity(xterm, {
      tabId,
      isOnScreen: () => isOnScreenRef.current,
      title: () => titleRef.current,
      onBell: (onScreen) => {
        const settings = currentEffectiveSettings();
        ringTerminalBell({
          onScreen,
          mode: resolveTerminalBell(settings),
          flash: bellFlash,
          announce: settings.screenReaderMode ? () => announceShownBell(tabId) : undefined,
        });
      },
    });

    // GPU-accelerated rendering (#2078). The WebGL addon replaces xterm's DOM
    // renderer with a WebGL2 canvas renderer — the single biggest render-
    // throughput win on high-volume output. It must be loaded AFTER open() so it
    // can attach to the already-created terminal DOM/dimensions.
    //
    // The context is a lease of on-screen terminals only (#4308): browser
    // engines cap active WebGL contexts per page at 16, so the controller
    // acquires one from a shared, capped pool while the terminal is visible and
    // releases it while hidden. Every failure path degrades to the DOM
    // renderer, never to a blank pane: a failed creation keeps the DOM renderer
    // for good, and a runtime context loss disposes the addon (xterm falls back
    // automatically) and retries on the next time the tab is shown.
    //
    // The forced full-viewport refresh after each flush (see flushOutput) is a
    // DOM-renderer paint fix (#1849). It is skipped while WebGL is active
    // (#2107) — tracked via webglRendererActiveRef, which mirrors the renderer
    // state below — and resumes automatically on a DOM fallback.
    let webglInitialAttach = true;
    const webglRenderer = createWebglRenderer({
      id: tabId,
      createAddon: () => new WebglAddon(),
      loadAddon: (addon) => xterm.loadAddon(addon as WebglAddon),
      log: (message) => frontendLog("terminal", message),
      onRendererChange: (renderer, reason) => {
        webglRendererActiveRef.current = renderer === "webgl";
        el.dataset.terminalRenderer = renderer;
        frontendLog("terminal", `renderer ${renderer} (${reason}) tab=${tabId}`);
        if (webglInitialAttach || reason === "disposed") return;
        // Only an on-screen swap re-fits (#4858). The DOM renderer measures an
        // unrounded cell and WebGL a device-pixel-floored one, so the same
        // container fits a different grid under each (e.g. 111 vs 117 cols).
        // Re-fitting a terminal that is being hidden would resize its PTY to the
        // DOM grid and back to the WebGL grid on the next show: two SIGWINCHs
        // per tab switch, and on Windows ConPTY a dropped keystroke. Nobody sees
        // a hidden terminal, so it keeps the grid it was last shown with; the
        // re-fit below on show then lands on that same grid and sends nothing.
        // A real container change while hidden is fitted once, on the next
        // show (#4863).
        if (reason === "hidden" || !isOnScreenRef.current) return;
        // The two renderers measure their own cells, so the grid fitted under
        // one no longer fills the container under the other and nothing else
        // re-fits it until the next resize (#4017). Re-fit once the swapped-in
        // renderer has measured (next frame); a changed grid flows to the PTY
        // through onResize as usual.
        requestAnimationFrame(() => {
          if (connectAbort.signal.aborted || horizontalScrollingRef.current) return;
          // Hidden again before the frame: leave its grid alone (see above).
          if (!isOnScreenRef.current) return;
          try {
            if (isProposedFitSafe(fitAddon)) fitAddon.fit();
          } catch (err) {
            // Once per renderer swap; the next ResizeObserver fit re-fits.
            frontendLog(
              "terminal",
              `re-fit after renderer swap failed tab=${tabId}: ${errorMessage(err)}`
            );
          }
        });
      },
    });
    webglRendererRef.current = webglRenderer;
    webglRenderer.setVisible(isOnScreenRef.current);
    webglInitialAttach = false;

    // Inline images: SIXEL + iTerm2 inline image protocol via the
    // lazily-imported image addon, with conservative memory caps (see
    // inlineImages.ts). Loaded after open() and after the renderer so its image
    // layer sits over whichever renderer (WebGL or DOM) is live. Images are kept
    // only in the addon's store, never in the text buffer, so the scrollback
    // snapshot below carries no image data — a reconnect replays text only.
    const inlineImages = createInlineImagesController(xterm, {
      enabled: appSettings.terminalInlineImages !== false,
      onError: (err) =>
        frontendLog("terminal", `inline images unavailable tab=${tabId}: ${errorMessage(err)}`),
      onReady: (elapsedMs, decoderReady) =>
        frontendLog(
          "terminal",
          `inline images ready tab=${tabId} after ${elapsedMs}ms` +
            (decoderReady ? "" : " (sixel decoder wait timed out)")
        ),
    });
    inlineImagesRef.current = inlineImages;
    const unregisterInlineImages = registerInlineImagesController(tabId, inlineImages);

    // Instantiate the syntax-highlighting engine for this xterm and apply the
    // effective config. Created before the scrollback replay below so its
    // onWriteParsed hook (registered by `enable`) also scans replayed content.
    // The engine self-disables on the alternate screen and never recolors cells
    // whose foreground the server already set (see syntaxHighlighting.ts).
    const highlightEngine = new SyntaxHighlightingEngine(xterm);
    highlightEngineRef.current = highlightEngine;
    applyHighlighting(highlightEngine);

    // Replay the previous instance's scrollback captured on the last teardown
    // (a reconnect disposes the old xterm — see cleanup below). Writing it here,
    // before the new session connects, means a failed reconnect still shows the
    // prior scrollback under the disconnect overlay instead of a blank pane
    // (#1126). Persistent/agent tabs re-fetch or re-forward an authoritative
    // buffer from the server during reattach, so replaying the local snapshot too
    // would double the scrollback — skip it for those and rely on the server
    // buffer. `persistentConnectionId` covers persistent agent tabs (they fetch
    // via `getAgentSessionBuffer`); a backend-driven resilient agent reconnect
    // (#2476/#2512) has NO `persistentConnectionId` but likewise re-attaches to a
    // live agent session whose ring buffer the daemon re-forwards as live output
    // (`MSG_BUFFER_REPLAY`) — so it must skip the local replay too, otherwise the
    // recovered scrollback renders twice (compounding across reconnect attempts).
    // Always clear the ref so an unrelated re-run starts empty.
    //
    // The serialized snapshot drops OSC 133, so the command marks captured with
    // it are rebuilt once the replay is parsed (#3420). The write callback runs
    // before any later (live) write is parsed, so the cursor still sits where
    // the snapshot left it. When the server supplies the buffer instead, its raw
    // bytes carry the OSC 133 marks and the handler rebuilds them.
    const commandMarks = new CommandMarkTracker(xterm, {
      decorations: currentSettingsView().terminalCommandDecorations !== false,
    });
    const savedCommandMarks = commandMarksSnapshotRef.current;
    commandMarksSnapshotRef.current = null;
    if (scrollbackSnapshotRef.current) {
      const serverWillSupplyBuffer =
        !!persistentConnectionIdRef.current || backendRedriveSuppliesScrollback(tabId);
      if (!serverWillSupplyBuffer) {
        writeAllSliced(xterm, scrollbackSnapshotRef.current, () =>
          commandMarks.restoreSnapshot(savedCommandMarks)
        );
      }
      scrollbackSnapshotRef.current = null;
    }

    // The terminal's vertical scrollbar lives in the gutter in every mode (xterm's
    // own overlay scrollbar is hidden via CSS), so it looks and behaves the same
    // whether or not horizontal scrolling is active.
    const scrollbar = createTerminalScrollbar({ xterm, gutter, thumb });
    scrollbarRef.current = scrollbar;

    // Intercept application shortcuts before xterm processes them. The routing
    // decision lives in terminalInputRouting.ts so it is unit-testable (#4350).
    xterm.attachCustomKeyEventHandler((e: KeyboardEvent) =>
      routeTerminalKeyEvent(e, {
        hasSession: !!sessionIdRef.current,
        isViewMode: isViewModeRef.current,
        passthroughEnabled: currentSettingsView().terminalKeyPassthrough !== false,
        hasCommandMarks: () => commandMarks.hasMarks(),
        isViewModeBannerUp: () => effectiveExited(currentSessionView()[tabId]),
        isSessionEndStripUp: () => sessionEndStripUp(currentSessionView()[tabId]),
        runSessionEndAction: () => {
          markTerminalRefocusPending(tabId);
          useAppStore.getState().reconnectTerminal(tabId);
        },
        isSessionLostUp: () => currentSessionView()[tabId]?.status === "sessionLost",
        startNewShell: () => {
          markTerminalRefocusPending(tabId);
          useAppStore.getState().startFreshShellForTab(tabId);
        },
        copySelection: () => copySelectionToClipboard(tabId),
        paste: () => pasteToTerminal(tabId),
        selectAll: () => xterm.selectAll(),
      })
    );

    // Track CWD via OSC 7 (POSIX shells: zsh, bash, WSL, SSH) — a file:// URI.
    const osc7Disposable = xterm.parser.registerOscHandler(7, (data: string) => {
      const cwd = parseOsc7Cwd(data);
      if (cwd !== null) {
        useAppStore.getState().setTabCwd(tabId, cwd);
        // The host names this machine for OSC 8 file:// links (#8834).
        rememberTabHost(tabId, data);
      }
      return true;
    });

    // Track CWD via OSC 9;9 (Windows Terminal native: PowerShell, cmd.exe) — a
    // raw Windows path, used verbatim.
    const osc9Disposable = xterm.parser.registerOscHandler(9, (data: string) => {
      const cwd = parseOsc9Cwd(data);
      if (cwd !== null) {
        useAppStore.getState().setTabCwd(tabId, cwd);
      }
      return true;
    });

    // OSC 133 semantic-prompt marks (#3415): prompt navigation,
    // command-output selection and the exit-status gutter. Inert when the shell
    // never emits OSC 133.
    // The first mark also ends the tab's "waiting for the first prompt" dot (#5891).
    const osc133Disposable = xterm.parser.registerOscHandler(OSC_133, (data: string) => {
      if (useShellPromptStore.getState().awaitingFirstPrompt[tabId] && parseOsc133(data) !== null) {
        clearAwaitingFirstPrompt(tabId);
      }
      return commandMarks.handleOsc(data);
    });
    // A shell-issued full reset (RIS, `ESC c` — e.g. the `reset` command) swaps in
    // a fresh buffer without disposing markers: forget the marks with it. Returns
    // false so xterm's own reset still runs.
    const risDisposable = xterm.parser.registerEscHandler({ final: "c" }, () => {
      commandMarks.reset();
      return false;
    });
    const unregisterCommandMarks = registerCommandMarkTracker(tabId, commandMarks);
    commandMarksRef.current = commandMarks;

    // The lines an automation types here are marked, never the user's own (#6021).
    const automationMarks: IDisposable[] = [];
    const unsubscribeAutomationTyping = subscribeAutomationTyping(tabId, (typing) => {
      // On the row its text echoes on, not where the cursor sat (#6183).
      automationMarks.push(placeAutomationMark(xterm, typing, showHistoryInSidebar));
    });

    // Track whether the user has scrolled away from the bottom.
    // Auto-scroll on new output is suppressed while the user is scrolled up.
    const onScrollDisposable = xterm.onScroll(() => {
      const buf = xterm.buffer.active;
      userScrolledUpRef.current = buf.viewportY < buf.baseY;
    });

    // Expose xterm instance on the DOM element for E2E test access
    (el as HTMLDivElement & { _xtermInstance?: XTerm })._xtermInstance = xterm;

    // Register element, xterm instance, and fit addon with the portal registry
    // The registry's fitTerminal (TerminalSlot adoption) asks this terminal
    // first: off screen, the fit is owed to the next show like a container
    // change (#4863), not run now on the DOM renderer's grid (#4872).
    register(tabId, el, xterm, fitAddon, () => {
      if (isOnScreenRef.current) return false;
      hiddenFitPendingRef.current = true;
      return true;
    });

    // Initial fit (may fail since element starts in parking)
    try {
      fitIfSafe(el, fitAddon);
    } catch {
      // Expected: the element is still parked (zero-size) here, so this fails
      // on most mounts. The pre-connect fit and the ResizeObserver re-fit, and
      // a trace per mount would be noise (#4520).
    }

    xtermRef.current = xterm;
    applyCursorRef.current();
    fitAddonRef.current = fitAddon;

    // Wire to backend
    setupTerminal(xterm, fitAddon, connectAbort.signal, connectId);

    // Re-fit once web fonts finish loading. The terminal font (Nerd Font
    // Mono) ships via @font-face with `font-display: swap` and usually loads
    // after the terminal opened, so xterm measured its cell against the
    // fallback font. xterm re-measures only on a font-option change, a resize
    // or a pixel-ratio change — none of which a font load is — so a plain
    // re-fit proposed the same fallback grid: on a Retina Mac 44 rows where the
    // loaded font fits 39, the bottom rows below the pane until the next
    // window resize (#5082). Make xterm measure the loaded font first.
    // `force`: re-fit even when the cell is unchanged (the initial load).
    //
    // The WebGL renderer also caches every glyph it has rasterised. A glyph
    // first drawn before the font loaded (the prompt, the first log lines)
    // was drawn with a fallback face, and the bundled faces share their
    // advance with those fallbacks, so the re-measure reports no change and
    // nothing redraws it: `-` and `:` kept another font's shape (#6380).
    // Clearing the atlas makes every glyph rasterise again with the font
    // that is loaded now.
    const refitForLoadedFont = (force: boolean) => {
      if (connectAbort.signal.aborted) return;
      xterm.clearTextureAtlas();
      const changed = remeasureCharSize(xterm);
      if (!changed && !force) return;
      if (changed) frontendLog("terminal", `font cell re-measured tab=${tabId}`);
      // Off screen the re-fit is owed to the next show, like a container
      // change (#4863); a parked container is not fitted at all (#5025).
      if (!isOnScreenRef.current) {
        hiddenFitPendingRef.current = true;
        return;
      }
      try {
        if (!horizontalScrollingRef.current) fitIfSafe(el, fitAddon);
      } catch (err) {
        // Once per font load; the next ResizeObserver fit will catch it.
        frontendLog("terminal", `re-fit after font load failed tab=${tabId}: ${errorMessage(err)}`);
      }
    };
    // A face that loads later (bold, a user-chosen web font) can change the
    // cell too; `loadingdone` fires once per batch of loaded faces.
    const onFontsLoaded = () => refitForLoadedFont(false);
    if (typeof document !== "undefined" && document.fonts) {
      void document.fonts
        .load(`${baseFontSize}px "${DEFAULT_TERMINAL_FACE}"`)
        // The re-fit below still runs against whatever font is in place.
        .catch((err: unknown) =>
          frontendLog("terminal", `terminal font failed to load: ${errorMessage(err)}`)
        )
        .then(() => document.fonts.ready)
        .then(() => refitForLoadedFont(true));
      document.fonts.addEventListener?.("loadingdone", onFontsLoaded);
    }

    // Forward wheel events from the gap below the canvas to xterm.
    // FitAddon rounds rows down, so there is almost always a small gap
    // between the canvas bottom and the container edge.  The scrollable
    // element only covers the canvas area, so wheel events in the gap
    // would be lost.  We catch them on the container and scroll xterm.
    const handleGapWheel = (e: WheelEvent) => {
      const scrollable = el.querySelector(".xterm-scrollable-element");
      if (scrollable && !scrollable.contains(e.target as Node)) {
        const lines = Math.round(e.deltaY / 25);
        if (lines !== 0) {
          xterm.scrollLines(lines);
          e.preventDefault();
        }
      }
    };
    el.addEventListener("wheel", handleGapWheel, { passive: false });

    // Cmd/Ctrl + wheel and pinch step the text size (#8835), unless the
    // program has mouse reporting on and the wheel is its.
    const wheelZoom = attachTerminalWheelZoom(el, {
      platform: getPlatform(),
      isMouseReportingActive: () => xterm.modes.mouseTrackingMode !== "none",
      step: (delta) => stepTerminalTextSize(tabId, delta),
    });

    // ResizeObserver follows the element even when reparented.
    // When the terminal element moves from parking into the visible slot,
    // the observer fires and we re-fit xterm to the real container size.
    // After fitting, kick the SmoothScrollableElement so it recalculates
    // its viewport height — it may have cached stale dimensions from when
    // the element was in parking (hidden, zero-size).
    const resizeObserver = new ResizeObserver((entries) => {
      // Skip fit while the element is in the off-screen parking div (1×1 px).
      // Fitting at 1×1 would resize the PTY to ~2 cols × 1 row, causing the
      // backend shell to redraw at that width and fill the buffer with
      // line-wrapped garbage that persists after the element is re-adopted.
      const entry = entries[0];
      if (
        entry &&
        (entry.contentRect.width < MIN_FIT_PX || entry.contentRect.height < MIN_FIT_PX)
      ) {
        frontendLog(
          "terminal",
          `ResizeObserver skipped fit (parking) tab=${tabId} rect=${entry.contentRect.width}×${entry.contentRect.height}`
        );
        return;
      }
      // Off screen: defer the fit until the terminal is shown (#4863). Fitting
      // now would size the PTY to the DOM renderer's grid, and the WebGL
      // re-lease on show would resize it again to the WebGL grid. Nobody sees a
      // hidden terminal, so one resize at show time is enough.
      if (!isOnScreenRef.current) {
        hiddenFitPendingRef.current = true;
        return;
      }
      if (entry) {
        frontendLog(
          "terminal",
          `ResizeObserver fit tab=${tabId} rect=${entry.contentRect.width}×${entry.contentRect.height} xterm=${xterm.cols}×${xterm.rows}`
        );
      }
      try {
        if (horizontalScrollingRef.current) {
          // Only resize PTY when rows change (window/panel resize).
          // Also recalculate visual width for new container dimensions.
          const dims = fitAddon.proposeDimensions();
          if (dims && dims.rows !== xterm.rows) {
            xterm.resize(HORIZONTAL_SCROLL_COLS, dims.rows);
            updateHorizontalScrollWidth(xterm, fitAddon, el);
          }
        } else if (isProposedFitSafe(fitAddon)) {
          // Second degenerate-resize guard (#2700): the element-rect floor above
          // rejects a ~0×0 (parking) rect, but a cross-panel / drag-to-edge
          // reparent fires this observer with a full-HEIGHT, ~0-WIDTH rect whose
          // width clears MIN_FIT_PX yet still proposes ~2 cols (FitAddon reserves
          // ~14px for the scrollbar first). Fitting then would clamp the PTY to
          // 2 columns and shred the scrollback. Skip on the proposed dims; a
          // later observer fire re-fits once the panel reaches real width.
          fitAddon.fit();
        }
        // Force SmoothScrollableElement to refresh its layout after the
        // viewport dimensions change.  Without this, the first output
        // after terminal creation cannot be scrolled to the bottom.
        if (!userScrolledUpRef.current) {
          // Skip an xterm torn down before the frame; scrolling it throws (#5464).
          requestAnimationFrame(() => {
            if (!connectAbort.signal.aborted) xterm.scrollToBottom();
          });
        }
        // The gutter height tracks the container, so re-render the thumb.
        scrollbar.update();
      } catch {
        // Hot path (every ResizeObserver fire): fit() throws while the container
        // is parked or mid-transition, and the next fire re-fits. A log line per
        // fire would flood the Log Viewer, so this stays silent (#4520).
      }
    });
    resizeObserver.observe(el);
    // Also follow the scroll viewport (#5121). Toggling horizontal scrolling
    // changes its insets (and the .xterm bottom reserve) but not the container's
    // size, so `el` alone never reports it. The toggle effect fits right after
    // flipping the class; a WebView whose computed style still lags that flip
    // (seen on the macOS CI runner) then fits to the previous mode's layout:
    // entering horizontal mode kept the last row under the bar, leaving it kept
    // the horizontal mode's grid. The viewport's box change lands after layout,
    // so this observer re-fits against the mode actually on screen. In normal
    // mode the viewport fills `el`, so a container resize still fires once.
    resizeObserver.observe(scrollViewport);

    // The scrollbar style can change under a live terminal (macOS turns overlay
    // bars into classic ones when a mouse is plugged in). The probe's content
    // box shrinks or grows with its bar, so observing it catches that. Re-size
    // the reserve and, in horizontal mode, re-fit the rows to it (#5280).
    const hscrollProbeObserver = new ResizeObserver(() => {
      if (!syncHscrollBar(el, hscrollProbe) || !horizontalScrollingRef.current) return;
      if (!isOnScreenRef.current) {
        hiddenFitPendingRef.current = true;
        return;
      }
      try {
        const dims = fitAddon.proposeDimensions();
        if (dims && dims.rows !== xterm.rows) xterm.resize(HORIZONTAL_SCROLL_COLS, dims.rows);
        updateHorizontalScrollWidth(xterm, fitAddon, el);
        scrollbar.update();
      } catch (err) {
        // Once per scrollbar-style change; the next ResizeObserver fit re-fits.
        frontendLog(
          "terminal",
          `re-fit after a scrollbar change failed tab=${tabId}: ${errorMessage(err)}`
        );
      }
    });
    hscrollProbeObserver.observe(hscrollProbe);

    // A device-pixel-ratio change (monitor move, display scale, the WebView
    // settling on its scale at start-up) leaves the container's CSS size alone,
    // so the observer above never fires — but the WebGL cell is floored to whole
    // device pixels and changes with the ratio. The old grid then overflows the
    // pane and its right-most columns are cut off (#5065). Re-fit once xterm has
    // re-measured for the new ratio (next frame); off screen it is owed to the
    // next show, like a container change (#4863).
    const stopDprWatch = watchDevicePixelRatio(window, (ratio) => {
      if (!isOnScreenRef.current) {
        hiddenFitPendingRef.current = true;
        return;
      }
      requestAnimationFrame(() => {
        if (connectAbort.signal.aborted || !isOnScreenRef.current) return;
        frontendLog("terminal", `re-fit after pixel ratio ${ratio} tab=${tabId}`);
        try {
          if (horizontalScrollingRef.current) {
            // Columns stay pinned; only the rows and the scroll width follow.
            const dims = fitAddon.proposeDimensions();
            if (dims && dims.rows !== xterm.rows) xterm.resize(HORIZONTAL_SCROLL_COLS, dims.rows);
            updateHorizontalScrollWidth(xterm, fitAddon, el);
          } else {
            fitIfSafe(el, fitAddon);
          }
          scrollbar.update();
        } catch (err) {
          // Once per ratio change; the next ResizeObserver fit re-fits.
          frontendLog(
            "terminal",
            `re-fit after a pixel ratio change failed tab=${tabId}: ${errorMessage(err)}`
          );
        }
      });
    });

    return () => {
      stopDprWatch();
      scrollAreaAlign.dispose();
      activityWatch.dispose();
      bellFlash.dispose();
      stopLeaveHint();
      stopMouseModeHint();
      if (typeof document !== "undefined") {
        document.fonts?.removeEventListener?.("loadingdone", onFontsLoaded);
      }
      connectAbort.abort();
      // If the tab is torn down while a connect is in flight (e.g. the user hit
      // Cancel on the connecting overlay), abort the backend's handshake instead
      // of leaving it to run to completion (#952). Cancel only THIS effect run's
      // connect id — never the bare tabId — so an overlapping newer attempt is
      // not aborted by this stale cleanup (#1125).
      if (inFlightConnects.has(connectId)) {
        fireAndForget(
          cancelConnecting(connectId),
          `abort in-flight connect ${connectId} on tab teardown`
        );
      }
      resizeObserver.disconnect();
      hscrollProbeObserver.disconnect();
      el.removeEventListener("wheel", handleGapWheel);
      wheelZoom.dispose();
      onScrollDisposable.dispose();
      osc7Disposable.dispose();
      osc9Disposable.dispose();
      osc133Disposable.dispose();
      risDisposable.dispose();
      unregisterCommandMarks();
      // Capture the marks for the scrollback snapshot taken below (#3420).
      try {
        commandMarksSnapshotRef.current = commandMarks.exportSnapshot();
      } catch (err) {
        frontendLog(
          "terminal",
          `command marks not captured for the scrollback snapshot tab=${tabId}: ${errorMessage(err)}`
        );
        commandMarksSnapshotRef.current = null;
      }
      commandMarks.dispose();
      if (commandMarksRef.current === commandMarks) commandMarksRef.current = null;
      unsubscribeAutomationTyping();
      for (const mark of automationMarks.splice(0)) mark.dispose();
      unregister(tabId);
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
      scrollbar.dispose();
      scrollbarRef.current = null;
      // Snapshot the scrollback so the next effect run (a reconnect re-runs this
      // effect via the retryCount dep) can replay it into the fresh xterm. This
      // is what makes the disconnect overlay's "Scrollback is preserved below"
      // hold true even when the reconnect fails (#1126). Serialize before
      // dispose; guard so a serialize failure never blocks teardown. Skipped on
      // a final unmount, where no next run exists and serializing a possibly
      // multi-MB buffer would only delay the close (#4308).
      scrollbackSnapshotRef.current = null;
      if (!isUnmountingRef.current) {
        try {
          const snapshot = serializeAddon.serialize();
          scrollbackSnapshotRef.current = snapshot.length > 0 ? snapshot : null;
        } catch (err) {
          frontendLog(
            "terminal",
            `Failed to snapshot scrollback tab=${tabId}: ${errorMessage(err)}`
          );
        }
      }
      // Dispose the highlighting engine on the same boundary as the xterm
      // instance so no decorations or write hooks leak past teardown.
      highlightEngine.dispose();
      highlightEngineRef.current = null;
      // Dispose the WebGL renderer explicitly before the terminal so its GPU
      // context/canvas and pool slot are released deterministically (#2078,
      // #4308). A no-op after a context-loss fallback or while hidden.
      webglRenderer.dispose();
      if (webglRendererRef.current === webglRenderer) webglRendererRef.current = null;
      // Dispose the inline-image addon (and cancel any in-flight lazy load) on
      // the same boundary as the terminal.
      unregisterInlineImages();
      inlineImages.dispose();
      if (inlineImagesRef.current === inlineImages) inlineImagesRef.current = null;
      // Reset the renderer flag so a reconnect starts on the DOM-safe path
      // (refresh enabled) until the new xterm re-activates WebGL (#2107).
      webglRendererActiveRef.current = false;
      // Dispose the web-links addon alongside the other addons so its link
      // provider is removed deterministically before the terminal.
      webLinksAddon.dispose();
      pathLinksDisposable.dispose();
      osc8FilterDisposable.dispose();
      clearHoveredTerminalLink(tabId);
      forgetTabHost(tabId);
      // Remove the native-paste suppressor before disposing xterm so the listener
      // never outlives its textarea (StrictMode double-invoke teardown, #2595).
      xtermTextarea?.removeEventListener("paste", suppressNativePaste, true);
      mouseClipboard?.dispose();
      xterm.dispose();
      el.remove();
      terminalElRef.current = null;
      scrollViewportRef.current = null;
      gutterRef.current = null;
      hscrollProbeRef.current = null;
      thumbRef.current = null;
      xtermRef.current = null;
      fitAddonRef.current = null;
    };
  }, [
    tabId,
    setupTerminal,
    register,
    unregister,
    copySelectionToClipboard,
    pasteToTerminal,
    registerSearchAddon,
    parkingRef,
    retryCount,
    applyHighlighting,
  ]);

  // Flag a final unmount for the xterm teardown above (#4308). A layout-effect
  // cleanup runs before every passive-effect cleanup when the component
  // unmounts, so the flag is set by the time the teardown decides whether to
  // serialize the scrollback. React StrictMode's simulated unmount re-runs the
  // setup, which clears the flag again.
  useLayoutEffect(() => {
    isUnmountingRef.current = false;
    return () => {
      isUnmountingRef.current = true;
    };
  }, []);

  // A closed tab leaves no activity mark or bell history behind (#8360).
  useEffect(() => () => forgetTabActivity(tabId), [tabId]);
  useEffect(
    () => () => {
      forgetTerminalInputSession(tabId);
      forgetInputNudge(tabId);
    },
    [tabId]
  );

  // Lease or release the WebGL context as the terminal enters or leaves the
  // screen (#4308). On mount the controller does not exist yet; the creation
  // effect reads isOnScreenRef instead.
  useLayoutEffect(() => {
    isOnScreenRef.current = isOnScreen;
    webglRendererRef.current?.setVisible(isOnScreen);
    if (!isOnScreen) return;
    // Shown: its new output and bell are in view, so the tab's mark goes (#8360).
    markTabActivitySeen(tabId);
    // Run the fit deferred while off screen (#4863) once the renderer leased
    // above has measured (next frame), so it lands on the grid the terminal is
    // shown with: one PTY resize. Fitting twice to the same grid is a no-op, so
    // the re-fits on show (visibility effect, renderer swap) send nothing more.
    let fitRafId: number | null = null;
    let fitRan = false;
    if (hiddenFitPendingRef.current) {
      hiddenFitPendingRef.current = false;
      fitRafId = requestAnimationFrame(() => {
        fitRan = true;
        const xterm = xtermRef.current;
        const fitAddon = fitAddonRef.current;
        const el = terminalElRef.current;
        // Hidden again before the frame: the effect cleanup re-armed the fit.
        if (!xterm || !fitAddon || !el || !isOnScreenRef.current) return;
        // Same degenerate-fit guards as every other fit path (#2693, #2700): a
        // ~0-sized container is left to the ResizeObserver to re-fit.
        if (!isFitReady(el)) return;
        try {
          if (horizontalScrollingRef.current) {
            applyHorizontalScrollResize(xterm, fitAddon, el);
          } else if (isProposedFitSafe(fitAddon)) {
            fitAddon.fit();
          }
          // As after a ResizeObserver fit: re-pin the bottom and re-render the thumb.
          if (!userScrolledUpRef.current) xterm.scrollToBottom();
          scrollbarRef.current?.update();
        } catch (err) {
          // Once per show; the next ResizeObserver fit re-fits.
          frontendLog("terminal", `deferred fit on show failed tab=${tabId}: ${errorMessage(err)}`);
        }
      });
    }
    // Hold input until the shown grid has settled (#4942). Showing can change
    // the grid (renderer swap re-fit, the deferred fit above, the slot adopting
    // the element, a ResizeObserver fit once the panel is laid out), and input
    // sent before that resize would reach the shell at the old width while the
    // terminal displays the new one. Checked each frame: released once the
    // container is laid out and a fit would keep xterm's grid; any resize a fit
    // sent meanwhile holds input itself until applied. The gate bounds the hold
    // if the grid never settles or frames stall (occluded window).
    const showSessionId = sessionIdRef.current;
    const releaseShowHold = showSessionId ? holdSessionInput(showSessionId, "show") : null;
    let showHoldRafId: number | null = null;
    let showFitStallTimer: ReturnType<typeof setTimeout> | null = null;
    const isShownGridSettled = () =>
      // Horizontal scrolling pins the column count, so only the frame is awaited.
      horizontalScrollingRef.current ||
      isGridSettled(terminalElRef.current, xtermRef.current, fitAddonRef.current);
    const settleShowHold = () => {
      if (showHoldRafId !== null) cancelAnimationFrame(showHoldRafId);
      if (showFitStallTimer !== null) clock.clearTimeout(showFitStallTimer);
      showHoldRafId = null;
      showFitStallTimer = null;
      releaseShowHold?.();
    };
    const releaseWhenSettled = () => {
      showHoldRafId = null;
      if (!isShownGridSettled()) {
        showHoldRafId = requestAnimationFrame(releaseWhenSettled);
        return;
      }
      settleShowHold();
    };
    // The fit the show owes normally runs within a frame. On a busy machine
    // (or a throttled view) it can come much later, and input released by the
    // gate's time bound would then reach the shell just before that resize
    // (#4958). So once the wait stalls, run the owed fit here; its resize then
    // holds input as usual.
    const fitIfStalled = () => {
      showFitStallTimer = null;
      const xterm = xtermRef.current;
      const fitAddon = fitAddonRef.current;
      const el = terminalElRef.current;
      if (isShownGridSettled() || !xterm || !fitAddon || !isFitReady(el)) return;
      if (!isProposedFitSafe(fitAddon)) return;
      frontendLog("terminal", `show-time fit stalled; fitting now tab=${tabId}`);
      try {
        fitAddon.fit();
      } catch (err) {
        frontendLog("terminal", `stalled show fit failed tab=${tabId}: ${errorMessage(err)}`);
      }
      if (isShownGridSettled()) settleShowHold();
    };
    if (releaseShowHold) {
      showHoldRafId = requestAnimationFrame(releaseWhenSettled);
      showFitStallTimer = clock.setTimeout(fitIfStalled, SHOW_FIT_STALL_MS);
    }
    return () => {
      if (fitRafId !== null) {
        cancelAnimationFrame(fitRafId);
        // Hidden (or unmounted) before the frame ran: the fit is still owed.
        if (!fitRan) hiddenFitPendingRef.current = true;
      }
      settleShowHold();
    };
  }, [isOnScreen, tabId]);

  // Re-fit and focus when visibility changes
  useEffect(() => {
    if (isVisible && fitAddonRef.current && xtermRef.current && terminalElRef.current) {
      // Skip the fit while the element is still ~0-sized (#2693). A move op makes
      // the moved tab visible in a freshly-created panel; this effect can fire
      // before that panel is laid out, and fitting a degenerate container resizes
      // the xterm/PTY to ~2 cols, destructively reflowing the scrollback. The
      // ResizeObserver re-fits once real dimensions land. Focus is still safe.
      if (isFitReady(terminalElRef.current)) {
        try {
          if (horizontalScrollingRef.current) {
            applyHorizontalScrollResize(
              xtermRef.current,
              fitAddonRef.current,
              terminalElRef.current
            );
          } else if (isProposedFitSafe(fitAddonRef.current)) {
            // Second degenerate-resize guard (#2700): a move op makes the tab
            // visible in a freshly-created panel that can be full-HEIGHT but
            // ~0-WIDTH when this fires, so isFitReady passes yet proposeDimensions
            // clamps to ~2 cols. Fitting there shreds the scrollback; skip and
            // let the ResizeObserver re-fit once real width lands.
            fitAddonRef.current.fit();
          }
        } catch (err) {
          // Once per visibility change, so a trace is cheap; the ResizeObserver
          // re-fits once the panel has real dimensions.
          frontendLog(
            "terminal",
            `fit on becoming visible failed tab=${tabId}: ${errorMessage(err)}`
          );
        }
      }
      // Not from an open menu (#9627): it would close the menu's open submenu.
      // Not in a split pane that is not the active one: focus entering a pane
      // activates it (#10044), which would move focus off the restored pane.
      if (!isFocusInOpenMenu() && !isTabInBackgroundPane(useAppStore.getState(), tabId)) {
        xtermRef.current.focus();
      }
    }
  }, [isVisible, tabId]);

  // React to horizontal scrolling state changes
  const horizontalScrolling = useAppStore((s) => s.tabHorizontalScrolling[tabId] ?? false);

  useEffect(() => {
    horizontalScrollingRef.current = horizontalScrolling;
    const el = terminalElRef.current;
    const scrollViewport = scrollViewportRef.current;
    const xterm = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!el || !scrollViewport || !xterm || !fitAddon) return;

    if (horizontalScrolling) {
      // The viewport (not el) becomes the horizontal scroll container and is
      // inset on the right (CSS) to reserve the gutter the vertical scrollbar
      // already occupies in normal mode. Size the bottom reserve from the bar
      // the engine really lays out before fitting to it (#5280).
      const probe = hscrollProbeRef.current;
      if (probe) syncHscrollBar(el, probe);
      scrollViewport.classList.add("terminal-horizontal-scroll");
      try {
        applyHorizontalScrollResize(xterm, fitAddon, el);
      } catch (err) {
        frontendLog(
          "terminal",
          `horizontal-scroll resize failed tab=${tabId}: ${errorMessage(err)}`
        );
      }
      scrollbarRef.current?.update();

      // Mark content dirty when new output arrives
      const writeParsedDisposable = xterm.onWriteParsed(() => {
        contentDirtyRef.current = true;
      });

      // Periodically update scroll width when keyboard is idle
      const KEYBOARD_IDLE_MS = 800;
      const CHECK_INTERVAL_MS = 500;
      const intervalId = clock.setInterval(() => {
        if (contentDirtyRef.current && clock.now() - lastInputTimeRef.current >= KEYBOARD_IDLE_MS) {
          contentDirtyRef.current = false;
          try {
            updateHorizontalScrollWidth(xterm, fitAddon, el);
          } catch {
            // Polled every CHECK_INTERVAL_MS: a measure fails while the terminal
            // is parked or mid-transition and the next tick retries. Silent so a
            // hidden tab cannot flood the Log Viewer (#4520).
          }
        }
      }, CHECK_INTERVAL_MS);

      return () => {
        writeParsedDisposable.dispose();
        clock.clearInterval(intervalId);
        contentDirtyRef.current = false;
      };
    } else {
      scrollViewport.classList.remove("terminal-horizontal-scroll");
      try {
        removeHorizontalScrollResize(xterm, fitAddon);
      } catch (err) {
        frontendLog(
          "terminal",
          `leaving horizontal scroll: re-fit failed tab=${tabId}: ${errorMessage(err)}`
        );
      }
      scrollbarRef.current?.update();
    }
  }, [horizontalScrolling, tabId]);

  // Keep the input's name in step with the tab's title (#6594).
  useEffect(() => {
    const xterm = xtermRef.current;
    if (xterm) labelTerminalInput(xterm, title);
  }, [title]);

  // React to settings changes on live terminals (per-tab overrides take precedence)
  // Effective = global settings + active workspace overrides.
  const projectedSettings = useEffectiveSettings();
  const theme = projectedSettings.theme;
  const fontFamily = projectedSettings.fontFamily;
  const fontSize = projectedSettings.fontSize;
  const lineHeight = projectedSettings.lineHeight;
  const cursorBlink = projectedSettings.cursorBlink;
  const cursorStyle = projectedSettings.cursorStyle;
  const scrollbackBuffer = projectedSettings.scrollbackBuffer;
  const screenReaderMode = projectedSettings.screenReaderMode;
  const strongerContrast = projectedSettings.strongerTerminalContrast;
  const highContrastTheme = useHighContrastThemeActive();
  const tabTermOpts = useAppStore((s) => s.tabTerminalOptions[tabId]);
  const tabTextSize = useAppStore((s) => s.tabTextSize[tabId]);

  useEffect(() => {
    const xterm = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!xterm) return;

    xterm.options.theme = getXtermTheme();
    xterm.options.fontFamily = terminalFontFamily(tabTermOpts?.fontFamily || fontFamily);
    xterm.options.fontSize = tabTextSize ?? tabTermOpts?.fontSize ?? fontSize ?? DEFAULT_FONT_SIZE;
    // Clamped: xterm's setter throws below 1 (#7137).
    xterm.options.lineHeight = terminalLineHeight(tabTermOpts?.lineHeight ?? lineHeight);
    xterm.options.cursorBlink = tabTermOpts?.cursorBlink ?? cursorBlink ?? DEFAULT_CURSOR_BLINK;
    xterm.options.cursorStyle = tabTermOpts?.cursorStyle ?? cursorStyle ?? DEFAULT_CURSOR_STYLE;
    xterm.options.scrollback =
      tabTermOpts?.scrollbackBuffer ?? scrollbackBuffer ?? DEFAULT_SCROLLBACK;
    xterm.options.screenReaderMode = screenReaderMode ?? false;
    xterm.options.minimumContrastRatio = terminalMinContrastRatio(
      strongerContrast,
      highContrastTheme
    );

    // Re-fit after font changes. Off screen the fit is deferred to the next
    // show, like a container change, so the PTY is resized once to the grid
    // the terminal is shown with rather than to the DOM grid first (#4863).
    if (fitAddon && !isOnScreenRef.current) {
      hiddenFitPendingRef.current = true;
    } else if (fitAddon) {
      try {
        if (!horizontalScrollingRef.current) {
          fitIfSafe(terminalElRef.current, fitAddon);
        }
      } catch (err) {
        // Once per settings change; a parked terminal re-fits when shown.
        frontendLog(
          "terminal",
          `re-fit after a font change failed tab=${tabId}: ${errorMessage(err)}`
        );
      }
    }
  }, [
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    cursorBlink,
    cursorStyle,
    scrollbackBuffer,
    screenReaderMode,
    strongerContrast,
    highContrastTheme,
    tabTermOpts,
    tabTextSize,
    tabId,
  ]);

  // While input is paused (#9117) the cursor is hidden, so the pane no longer
  // reads as a live prompt; it comes back as configured when input resumes.
  // Applied imperatively (no React state): after the settings effect above,
  // which resets the cursor and theme, and on every change of the rule.
  applyCursorRef.current = () => {
    const xterm = xtermRef.current;
    if (!xterm) return;
    applyInputCursor(xterm, cursorPausedRef.current, {
      cursorBlink: tabTermOpts?.cursorBlink ?? cursorBlink ?? DEFAULT_CURSOR_BLINK,
      cursorStyle: tabTermOpts?.cursorStyle ?? cursorStyle ?? DEFAULT_CURSOR_STYLE,
      theme: getXtermTheme(),
    });
    if (cursorPausedRef.current) terminalElRef.current?.setAttribute("data-input-paused", "true");
    else terminalElRef.current?.removeAttribute("data-input-paused");
  };
  useEffect(() => {
    applyCursorRef.current();
  }, [theme, cursorBlink, cursorStyle, tabTermOpts, highContrastTheme]);
  useEffect(
    () =>
      watchInputPause(tabId, (reason) => {
        cursorPausedRef.current = reason !== null;
        applyCursorRef.current();
      }),
    [tabId]
  );

  // Re-apply highlighting when the global config, the per-connection override, or
  // the per-session toggle changes on a live terminal. `applyHighlighting`
  // resolves all three from the store, so re-running it on any of these keeps the
  // engine in sync — including toggling it off live, which drops all decorations.
  const globalHighlighting = projectedSettings.syntaxHighlighting;
  const sessionHighlightingOverride = useAppStore((s) =>
    existingSessionId ? s.sessionHighlighting[existingSessionId] : undefined
  );

  useEffect(() => {
    const engine = highlightEngineRef.current;
    if (!engine) return;
    applyHighlighting(engine);
  }, [
    applyHighlighting,
    globalHighlighting,
    tabTermOpts,
    sessionHighlightingOverride,
    existingSessionId,
  ]);

  // Toggle the OSC 133 exit-status gutter live (#3415).
  const commandDecorations = projectedSettings.terminalCommandDecorations;
  useEffect(() => {
    commandMarksRef.current?.setDecorationsEnabled(commandDecorations !== false);
  }, [commandDecorations]);

  // Switch emoji grapheme clustering live (#4177). Affects output written after
  // the switch; lines already in the buffer keep their layout.
  const combineEmoji = projectedSettings.combineEmoji === true;
  useEffect(() => {
    const xterm = xtermRef.current;
    if (xterm) applyCombineEmoji(xterm, combineEmoji);
  }, [combineEmoji]);

  // Toggle inline images live.
  const inlineImagesEnabled = projectedSettings.terminalInlineImages !== false;
  useEffect(() => {
    inlineImagesRef.current?.setEnabled(inlineImagesEnabled);
  }, [inlineImagesEnabled]);

  // Keep the backend's per-session line ending in sync when the global default
  // or this connection's override changes while the terminal is open.
  const defaultLineEnding = projectedSettings.defaultLineEnding;
  useEffect(() => {
    const sessionId = sessionIdRef.current;
    if (sessionId) void pushLineEnding(tabId, sessionId);
  }, [tabTermOpts, defaultLineEnding, tabId]);

  // Terminal renders nothing — TerminalSlot handles display
  return null;
}
