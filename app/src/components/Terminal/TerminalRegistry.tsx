import {
  createContext,
  useContext,
  useRef,
  useCallback,
  useMemo,
  useEffect,
  ReactNode,
} from "react";
import { Terminal as XTerm, type IDisposable } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  SearchAddon,
  type ISearchOptions,
  type ISearchResultChangeEvent,
} from "@xterm/addon-search";
import { save } from "@/services/nativeDialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import {
  readText as readClipboard,
  writeText as writeClipboard,
} from "@tauri-apps/plugin-clipboard-manager";
import { resizeTerminal, sendInput } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import {
  clearKeepingPrompt,
  nudgeSessionSize,
  softResetTerminal,
  wipeTerminal,
} from "./terminalClearReset";
import { sendInputDetached } from "@/services/detachedSessionInput";
import { echoLocalInput } from "@/services/serialLocalEcho";
import { reserveSessionInputSlot, type SessionInputSlot } from "@/services/sessionInputGate";
import {
  registerTerminalInputInjector,
  registerTerminalReadyProbe,
  registerTerminalWiper,
} from "@/services/macroPlayback";
import { SessionId } from "@/types/terminal";
import { useAppStore } from "@/store/appStore";
import { currentBroadcastView } from "@/store/broadcastBridge";
import { currentSettingsView } from "@/store/settingsBridge";
import { frontendLog } from "@/utils/frontendLog";
import { readTerminalPrompt } from "@/services/passwordPrompt";
import { bufferToLogicalLines } from "@/utils/terminalBuffer";
import { terminalOutputBaseName, terminalOutputFileName } from "@/utils/terminalOutputFileName";
import { transcriptName } from "@/store/sessionLoggingState";
import { quoteName } from "@/utils/joinWords";
import { toastSavedFile } from "./sessionLoggingActions";
import { isFitReady, isProposedFitSafe } from "./safeFit";
import { isValidSearchPattern } from "./terminalSearchPattern";
import {
  decorateCurrentMatch,
  runSearch,
  selectionKey,
  type SearchStepOptions,
} from "./terminalSearchSteps";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";
import { inputPauseReason, inputSessionOf, nudgeInputPaused } from "./inputReady";
import {
  copyTerminalOutput,
  copyTerminalSelection,
  readClipboardForPaste,
  reportCopySelectionFailure,
} from "./terminalClipboardFeedback";
import { getComposedLayout } from "@/store/layoutHelpers";
import { findLeafByTab } from "@/utils/panelTree";
import {
  bracketPaste,
  joinPasteLines,
  pasteConfirmKind,
  stripControlChars,
  stripPasteMarkers,
} from "./pasteSafety";

/**
 * How long (ms) a paste waiting on the large-paste confirmation keeps its place
 * in the input order (#5026). The dialog is modal, so typing cannot reach the
 * terminal meanwhile; the bound only stops a forgotten dialog from holding
 * injected input forever. After it the paste, if confirmed, simply goes last.
 */
const PASTE_CONFIRM_SLOT_MAX_MS = 60_000;

/** The title of the tab `tabId` in the composed layout, if it is open. */
function tabTitle(tabId: string): string | undefined {
  const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
  return leaf?.tabs.find((t) => t.id === tabId)?.title;
}

/**
 * Ask where to save a terminal's `content`, proposing `defaultPath`, and write
 * it (#10114). A save confirms with the same toast as a stopped session log:
 * the file's name and path, Open and the file-manager link. A failure says why
 * and offers Retry, which asks again on the same file, so nothing fails
 * silently. Never rejects.
 */
async function saveTerminalOutput(content: string, defaultPath: string): Promise<void> {
  let filePath: string | null = null;
  try {
    filePath = await save({ title: "Save terminal content", defaultPath });
    if (!filePath) return;
    await writeTextFile(filePath, content);
  } catch (err) {
    toast.failure({
      title: "Couldn't save the terminal output",
      reason: err,
      // Nothing was written; asking again is safe and keeps the chosen name.
      retry: () => void saveTerminalOutput(content, filePath ?? defaultPath),
      retryTestId: "terminal-output-save-retry",
      testId: "terminal-output-save-failed",
    });
    return;
  }
  toastSavedFile({
    title: `Saved the terminal output ${quoteName(transcriptName(filePath))}`,
    path: filePath,
    testId: "terminal-output-saved",
  });
}

/**
 * The number of connected terminals a paste into `tabId` reaches when `tabId`
 * is the active broadcast source, else `0`: `targets` is what the paste is
 * sent to. Counted for every paste, with or without a line break, so a
 * confirmation never names one terminal for a paste that fans out (#3443,
 * #9115).
 */
function broadcastPasteTargetCount(tabId: string, targets: readonly unknown[]): number {
  const view = currentBroadcastView();
  if (!view.active || view.sourceTabId !== tabId) return 0;
  return targets.length;
}

/**
 * Minimum spacing between two paste triggers for the *same* terminal tab. A
 * duplicated/bounced OS mouse signal (seen on Windows right-click, #2595) fires
 * the paste action more than once for a single gesture, inserting the clipboard
 * content twice. Any second trigger for a tab within this window is dropped.
 *
 * The window is deliberately wide enough to tolerate the input-relay jitter of
 * Windows Remote Desktop (mstsc, the OS session-remoting used to VIEW termiHub —
 * unrelated to termiHub's own RDP / rdp-sidecar connection type). The original
 * #2595 fix used 50 ms, which works locally (a bounced signal arrives within a
 * few ms) but is far too tight over Windows Remote Desktop: the OS remote-desktop
 * relay delivers the duplicated context-menu/mouse event with variable latency
 * and coalescing, so the second trigger for a single right-click arrives WELL
 * more than 50 ms later and slipped past the guard — still double-pasting. 300 ms
 * absorbs that relay jitter while staying short enough that no human deliberately
 * right-click-pastes the SAME tab twice that fast. The guard is default-on and
 * keyed per tab, so pasting into two different tabs in quick succession is
 * unaffected.
 */
export const PASTE_DEBOUNCE_MS = 300;

/** Called with every terminal instance as it is registered. */
export type TerminalRegisterObserver = (tabId: string, xterm: XTerm) => void;

let registerObserver: TerminalRegisterObserver | null = null;

/**
 * Observe terminal registrations (`null` stops). Only the lazily loaded test
 * bridge sets this, to tap each terminal's raw output stream (#4931), so a
 * production bundle carries just this hook, not the tap.
 */
export function setTerminalRegisterObserver(observer: TerminalRegisterObserver | null): void {
  registerObserver = observer;
}

/** A registered terminal's live objects, see `getTerminalHandles`. */
export interface TerminalHandles {
  element: HTMLDivElement;
  xterm: XTerm;
  fitAddon: FitAddon;
}

interface TerminalRegistryContextType {
  /**
   * Register a terminal's xterm container element, xterm instance, and fit addon.
   *
   * `deferFitIfOffScreen` is the terminal's own on-screen check (#4872): called
   * by {@link fitTerminal} before fitting, it returns `true` when the terminal
   * is off screen and has recorded the fit as owed on its next show (#4863), so
   * the registry must not fit it now.
   */
  register: (
    tabId: string,
    element: HTMLDivElement,
    xterm: XTerm,
    fitAddon: FitAddon,
    deferFitIfOffScreen?: () => boolean
  ) => void;
  /** Unregister a terminal element (on terminal close). */
  unregister: (tabId: string) => void;
  /**
   * Call `listener` whenever a terminal element is registered for `tabId`
   * (#5620). A reconnect re-runs the Terminal's creation effect and registers a
   * fresh, parked element while the tab's `TerminalSlot` stays mounted (the
   * automatic reconnect shows a strip, not an overlay that would remount the
   * slot), so the slot listens here to adopt it. Returns the unsubscribe.
   */
  onRegister: (tabId: string, listener: () => void) => () => void;
  /** Get the registered element for a tab. */
  getElement: (tabId: string) => HTMLDivElement | undefined;
  /**
   * The registered container element, xterm instance and fit addon for a tab,
   * or `undefined` when no terminal is registered. Only the test bridge's
   * render-path verbs (`measureTerminal` / `loseTerminalWebglContext`, #2988)
   * read through it; app code goes through the narrower accessors here.
   */
  getTerminalHandles: (tabId: string) => TerminalHandles | undefined;
  /** Focus the xterm instance for a tab so it receives keyboard input. */
  focusTerminal: (tabId: string) => void;
  /**
   * Clear a tab's scrollback and the screen above the prompt line, which moves
   * to the top (#8832). Leaves a full-screen program's alternate screen alone
   * and says so. `includeCursorLine` erases the prompt line too, for a terminal
   * about to be repainted from the session's scrollback (Reclaim).
   */
  clearTerminal: (tabId: string, options?: { includeCursorLine?: boolean }) => void;
  /**
   * Reset a tab's terminal emulator after a program left it garbled (#8832):
   * charset, modes, mouse reporting, cursor, alternate screen. Keeps the
   * scrollback and the session, and nudges the session's size so the program
   * redraws.
   */
  resetTerminal: (tabId: string) => void;
  /**
   * Read a terminal's reconstructed logical-line text, or `undefined` when no
   * terminal is registered for the tab. Used by the in-app test bridge to assert
   * on displayed terminal output without scraping the GPU canvas.
   */
  getTerminalContent: (tabId: string, joinFullWidthRows?: boolean) => string | undefined;
  /**
   * Scroll a terminal's viewport by `lines` logical lines (negative = up into
   * scrollback), or jump to the bottom when `toBottom` is true. Routes through
   * xterm's own scroll so the same `onScroll` event a wheel gesture fires also
   * fires here (the auto-scroll guard keys off it). Returns `true` when a
   * terminal was registered for the tab, `false` otherwise. Used by the test
   * bridge to exercise auto-scroll without synthesizing canvas wheel events.
   */
  scrollTerminal: (tabId: string, lines: number, toBottom?: boolean) => boolean;
  /**
   * Read a terminal's viewport scroll position as `{ viewportY, baseY }`, or
   * `undefined` when no terminal is registered for the tab. `viewportY < baseY`
   * means scrolled up into scrollback; equal means pinned to the bottom. Used by
   * the test bridge to assert auto-scroll behavior without scraping the canvas.
   */
  getTerminalViewport: (tabId: string) => { viewportY: number; baseY: number } | undefined;
  /**
   * Save terminal buffer content to a file via the native save dialog,
   * proposing `<tab title>-<yyyyMMdd-HHmmss>.txt` (#10114). Confirms with the
   * saved-file toast, reports a failure with Retry, and says when there is
   * nothing to save; never rejects.
   */
  saveTerminalToFile: (tabId: string) => Promise<void>;
  /**
   * Copy terminal buffer content to the clipboard. Confirms with a toast, says
   * so when there is nothing to copy, and reports a failed write; never rejects.
   */
  copyTerminalToClipboard: (tabId: string) => Promise<void>;
  /** Open the terminal buffer content in a new unsaved (scratch) editor tab. */
  openTerminalInEditor: (tabId: string, tabTitle: string) => void;
  /** Get the current text selection in a terminal, or undefined if none. */
  getTerminalSelection: (tabId: string) => string | undefined;
  /** Clear the current text selection in a terminal. */
  clearTerminalSelection: (tabId: string) => void;
  /**
   * Whether the app running in a terminal has enabled xterm mouse reporting
   * (`mouseTrackingMode !== "none"`). While it has, a plain right-click belongs
   * to the app, not to termiHub's quick action / context menu (#3801).
   */
  isMouseReportingActive: (tabId: string) => boolean;
  /** Select the entire terminal buffer (no-op if the tab has no terminal). */
  selectAllInTerminal: (tabId: string) => void;
  /**
   * Copy the current text selection to the clipboard (no-op if nothing selected).
   * A failed write raises the "Couldn't copy selection" toast; never rejects.
   */
  copySelectionToClipboard: (tabId: string) => Promise<void>;
  /**
   * Resolve a tab's live backend session ID, or `undefined` when no session is
   * registered for the tab. Stable accessor over the internal `tabId → sessionId`
   * map; used by the broadcast-input fan-out (#1955) to dispatch typed input to
   * every target session.
   */
  getSessionId: (tabId: string) => SessionId | undefined;
  /** Associate a backend session ID with a tab for paste support. */
  registerSession: (tabId: string, sessionId: SessionId) => void;
  /** Remove the session ID association for a tab. */
  unregisterSession: (tabId: string) => void;
  /**
   * Paste into a terminal by sending it as input. Pastes `text` when given (the
   * Linux primary selection on middle-click, #6755), otherwise the clipboard.
   * Either way the paste safety checks apply. A clipboard that can't be read or
   * holds no text is reported with a toast; never rejects.
   */
  pasteToTerminal: (tabId: string, text?: string) => Promise<void>;
  /**
   * Write `data` into the backend session bound to `tabId`, returning `true` when
   * a session was found and the input was sent, or `false` when no session is
   * registered for the tab. Used by the in-app test bridge to drive a shell;
   * routes through the same `send_input` choke point as interactive typing, so
   * line-ending normalization applies.
   */
  sendInputToTerminal: (tabId: string, data: string) => Promise<boolean>;
  /** Register a search addon for a terminal tab. */
  registerSearchAddon: (tabId: string, addon: SearchAddon) => void;
  /**
   * Subscribe to search result-count changes for a tab (current index + total
   * match count). Returns an unsubscribe function. Backed by the search addon's
   * `onDidChangeResults` event.
   */
  onSearchResults: (
    tabId: string,
    listener: (results: ISearchResultChangeEvent) => void
  ) => () => void;
  /**
   * Search forward in the terminal. With `step.fromCurrentMatch`, start at the
   * current match instead of past it (a changed query or option, #8493).
   */
  findNext: (
    tabId: string,
    query: string,
    options?: ISearchOptions,
    step?: SearchStepOptions
  ) => boolean;
  /** Search backward in the terminal. */
  findPrevious: (tabId: string, query: string, options?: ISearchOptions) => boolean;
  /**
   * Clear search decorations in the terminal. With `clearSearchSelection`, the
   * selection the last search step made is cleared too, but only while it is
   * still exactly that match: a selection the user made is left alone (#6552).
   */
  clearSearchDecorations: (tabId: string, options?: { clearSearchSelection?: boolean }) => void;
  /**
   * Fit the terminal to its current container dimensions. A terminal that is
   * off screen is not fitted: the fit is deferred to its next show (#4872).
   */
  fitTerminal: (tabId: string) => void;
  /** Ref to the off-screen parking div for orphaned terminal elements. */
  parkingRef: React.RefObject<HTMLDivElement | null>;
}

const TerminalRegistryContext = createContext<TerminalRegistryContextType | null>(null);

export function useTerminalRegistry() {
  const ctx = useContext(TerminalRegistryContext);
  if (!ctx) throw new Error("useTerminalRegistry must be used within TerminalPortalProvider");
  return ctx;
}

/**
 * Provides a registry for terminal DOM elements and an off-screen parking area.
 * Terminal components register their xterm container elements here.
 * TerminalSlot components adopt these elements into panel slots via DOM reparenting.
 */
export function TerminalPortalProvider({ children }: { children: ReactNode }) {
  const registryRef = useRef(new Map<string, HTMLDivElement>());
  const xtermRegistryRef = useRef(new Map<string, XTerm>());
  const fitAddonRegistryRef = useRef(new Map<string, FitAddon>());
  const deferFitRegistryRef = useRef(new Map<string, () => boolean>());
  const sessionRegistryRef = useRef(new Map<string, SessionId>());
  const searchAddonRegistryRef = useRef(new Map<string, SearchAddon>());
  // Last-known result counts per tab + the `onDidChangeResults` subscriptions
  // wiring the addon to the search bar. Listeners let the (React) search bar
  // reactively render "current / total" without polling.
  const searchResultsListenersRef = useRef(
    new Map<string, Set<(results: ISearchResultChangeEvent) => void>>()
  );
  const searchResultsDisposableRef = useRef(new Map<string, IDisposable>());
  // Per tab, the selection range the last successful search step selected, so a
  // search reset can clear the search's own selection without touching one the
  // user made (#6552).
  const searchSelectionRef = useRef(new Map<string, string>());
  // Per tab, the mark drawn over the current match above the selection (#8493).
  const currentMatchMarkRef = useRef(new Map<string, IDisposable>());
  // Per-tab timestamp of the last accepted paste, used to drop a bounced/duplicated
  // paste trigger for the same tab within PASTE_DEBOUNCE_MS (#2595).
  const lastPasteAtRef = useRef(new Map<string, number>());
  const parkingRef = useRef<HTMLDivElement | null>(null);
  // Per-tab listeners notified on each registration (#5620, see `onRegister`).
  const registerListenersRef = useRef(new Map<string, Set<() => void>>());

  const onRegister = useCallback((tabId: string, listener: () => void) => {
    const listeners = registerListenersRef.current;
    let set = listeners.get(tabId);
    if (!set) {
      set = new Set();
      listeners.set(tabId, set);
    }
    set.add(listener);
    return () => {
      const current = listeners.get(tabId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(tabId);
    };
  }, []);

  const register = useCallback(
    (
      tabId: string,
      element: HTMLDivElement,
      xterm: XTerm,
      fitAddon: FitAddon,
      deferFitIfOffScreen?: () => boolean
    ) => {
      registryRef.current.set(tabId, element);
      xtermRegistryRef.current.set(tabId, xterm);
      fitAddonRegistryRef.current.set(tabId, fitAddon);
      registerObserver?.(tabId, xterm);
      if (deferFitIfOffScreen) {
        deferFitRegistryRef.current.set(tabId, deferFitIfOffScreen);
      } else {
        deferFitRegistryRef.current.delete(tabId);
      }
      // Let a mounted slot adopt the new element (#5620). Copied first: a
      // listener may unsubscribe while the set is being walked.
      const listeners = registerListenersRef.current.get(tabId);
      if (listeners) for (const listener of [...listeners]) listener();
    },
    []
  );

  const unregister = useCallback((tabId: string) => {
    registryRef.current.delete(tabId);
    xtermRegistryRef.current.delete(tabId);
    fitAddonRegistryRef.current.delete(tabId);
    deferFitRegistryRef.current.delete(tabId);
    sessionRegistryRef.current.delete(tabId);
    searchAddonRegistryRef.current.delete(tabId);
    searchResultsDisposableRef.current.get(tabId)?.dispose();
    searchResultsDisposableRef.current.delete(tabId);
    searchResultsListenersRef.current.delete(tabId);
    searchSelectionRef.current.delete(tabId);
    currentMatchMarkRef.current.get(tabId)?.dispose();
    currentMatchMarkRef.current.delete(tabId);
    lastPasteAtRef.current.delete(tabId);
  }, []);

  const getElement = useCallback((tabId: string) => {
    return registryRef.current.get(tabId);
  }, []);

  const getTerminalHandles = useCallback((tabId: string): TerminalHandles | undefined => {
    const element = registryRef.current.get(tabId);
    const xterm = xtermRegistryRef.current.get(tabId);
    const fitAddon = fitAddonRegistryRef.current.get(tabId);
    if (!element || !xterm || !fitAddon) return undefined;
    return { element, xterm, fitAddon };
  }, []);

  const focusTerminal = useCallback((tabId: string) => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (xterm) {
      xterm.focus();
    }
  }, []);

  const fitTerminal = useCallback((tabId: string) => {
    const fitAddon = fitAddonRegistryRef.current.get(tabId);
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!fitAddon) return;
    // Off screen: let the terminal defer the fit to its next show (#4872).
    // TerminalSlot re-fits on every adopt, including the slots of hidden tabs
    // when a split / move / merge re-creates a panel's slots. Fitting a hidden
    // terminal sizes its PTY to the DOM renderer's grid, and the WebGL re-lease
    // on show resizes it again to the WebGL grid: two PTY resizes for one
    // layout change (the case #4863 fixed for the ResizeObserver path).
    if (deferFitRegistryRef.current.get(tabId)?.()) {
      frontendLog("terminal_registry", `fitTerminal deferred (off screen) tab=${tabId}`);
      return;
    }
    const el = registryRef.current.get(tabId);
    const w = el?.offsetWidth ?? -1;
    const h = el?.offsetHeight ?? -1;
    // Never fit a degenerate container (#2693). TerminalSlot re-fits at adopt
    // time, right after reparenting the element into a panel that a drag/move op
    // may not have laid out yet. Fitting a ~0-sized element makes FitAddon
    // propose ~2 cols × 1 row; resizing the xterm (and its PTY) that narrow
    // reflows the buffer destructively and loses the scrollback — the real
    // "scrollback lost on drag/move" bug. Skip until real dimensions land; the
    // ResizeObserver re-fits (same guard) once layout settles.
    if (!isFitReady(el)) {
      frontendLog("terminal_registry", `fitTerminal skipped (container ${w}×${h}) tab=${tabId}`);
      return;
    }
    // Second guard (#2700): a cross-panel / edge reparent transiently lays the
    // destination panel out full-HEIGHT but ~0-WIDTH, so isFitReady passes
    // (offsetWidth clears the 10px floor) yet proposeDimensions still clamps to
    // ~2 cols (it subtracts a ~14px scrollbar reservation first). Applying that
    // resize reflows the scrollback into 2-column garbage. Skip on the proposed
    // dimensions — the value that actually reaches the PTY.
    if (!isProposedFitSafe(fitAddon)) {
      frontendLog(
        "terminal_registry",
        `fitTerminal skipped (degenerate proposed cols) tab=${tabId} el=${w}×${h}`
      );
      return;
    }
    frontendLog(
      "terminal_registry",
      `fitTerminal tab=${tabId} el=${w}×${h} xterm=${xterm?.cols}×${xterm?.rows}`
    );
    // Capture whether the user was following the output BEFORE the fit: a
    // reflow can move baseY, and only a terminal that was already at the bottom
    // should be re-pinned there. A user who scrolled up to read history keeps
    // their position across zoom / cross-panel moves (#4350) — the same rule
    // the ResizeObserver path applies via userScrolledUpRef.
    const activeBuffer = xterm?.buffer.active;
    const wasAtBottom = !activeBuffer || activeBuffer.viewportY >= activeBuffer.baseY;
    try {
      fitAddon.fit();
      frontendLog(
        "terminal_registry",
        `fitTerminal after fit tab=${tabId} xterm=${xterm?.cols}×${xterm?.rows}`
      );
    } catch (err) {
      frontendLog("terminal_registry", `fitTerminal fit error tab=${tabId}: ${errorMessage(err)}`);
    }
    if (xterm) {
      requestAnimationFrame(() => {
        // The tab may have closed or reconnected before this frame. Its xterm is
        // then unregistered and disposed, and xterm's renderer is gone, so a
        // scroll would throw an uncaught TypeError (#5464).
        if (xtermRegistryRef.current.get(tabId) !== xterm) return;
        if (wasAtBottom) {
          xterm.scrollToBottom();
        }
        // Force a full repaint of the viewport. fitAddon.fit() only re-renders
        // when the computed cols/rows actually change; when a terminal is
        // reparented into a same-size container — e.g. zooming a tab into the
        // overlay — fit() is a no-op, so the renderer keeps showing stale/blank
        // rows until a scroll event marks them dirty. That is why zoomed content
        // only appeared after scrolling up/down. Refreshing every visible row
        // makes the repaint deterministic so content shows immediately (#1823).
        xterm.refresh(0, Math.max(0, xterm.rows - 1));
      });
    }
  }, []);

  const clearTerminal = useCallback((tabId: string, options?: { includeCursorLine?: boolean }) => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!xterm) return;
    const scrollToBottomNextFrame = () =>
      requestAnimationFrame(() => {
        // Skip an xterm disposed before this frame (see fitTerminal, #5464).
        if (xtermRegistryRef.current.get(tabId) === xterm) xterm.scrollToBottom();
      });
    if (options?.includeCursorLine) {
      wipeTerminal(xterm, scrollToBottomNextFrame);
      return;
    }
    clearKeepingPrompt(xterm, (cleared) => {
      if (cleared) {
        scrollToBottomNextFrame();
        return;
      }
      // toast-policy: explains-outcome — Clear did nothing, and this says why
      toast.info("A full-screen program is running, so Clear left its screen alone");
    });
  }, []);

  const resetTerminal = useCallback((tabId: string) => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!xterm) return;
    softResetTerminal(xterm, () => {
      if (xtermRegistryRef.current.get(tabId) !== xterm) return;
      xterm.refresh(0, Math.max(0, xterm.rows - 1));
      const sessionId = sessionRegistryRef.current.get(tabId);
      if (!sessionId) return;
      nudgeSessionSize(xterm, (cols, rows) => resizeTerminal(sessionId, cols, rows)).catch(
        (err: unknown) =>
          frontendLog("terminal", `reset: resize nudge failed tab=${tabId}: ${errorMessage(err)}`)
      );
    });
  }, []);

  const getTerminalContent = useCallback(
    (tabId: string, joinFullWidthRows = false): string | undefined => {
      const xterm = xtermRegistryRef.current.get(tabId);
      if (!xterm) return undefined;
      return bufferToLogicalLines(xterm.buffer.active, xterm.cols, joinFullWidthRows);
    },
    []
  );

  const scrollTerminal = useCallback((tabId: string, lines: number, toBottom = false): boolean => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!xterm) return false;
    if (toBottom) {
      xterm.scrollToBottom();
    } else {
      xterm.scrollLines(lines);
    }
    return true;
  }, []);

  const getTerminalViewport = useCallback(
    (tabId: string): { viewportY: number; baseY: number } | undefined => {
      const xterm = xtermRegistryRef.current.get(tabId);
      if (!xterm) return undefined;
      const buf = xterm.buffer.active;
      return { viewportY: buf.viewportY, baseY: buf.baseY };
    },
    []
  );

  const saveTerminalToFile = useCallback(
    async (tabId: string) => {
      // Saved files should reflect logical lines, so rejoin hard wraps at the
      // terminal width in addition to xterm's own soft wraps.
      const content = getTerminalContent(tabId, true);
      if (!content || content.trim() === "") {
        // The row stays on: #9974 reworks the Output ▸ rows' reasons, so an
        // empty terminal says so here, as Copy all does (#10114).
        // toast-policy: explains-outcome — nothing was saved, and nothing shows it
        toast.info("Nothing to save yet");
        return;
      }
      await saveTerminalOutput(content, terminalOutputFileName(tabTitle(tabId) ?? "", clock.now()));
    },
    [getTerminalContent]
  );

  const copyTerminalToClipboard = useCallback(
    async (tabId: string) => {
      const content = getTerminalContent(tabId);
      if (content === undefined) return;

      // Use the Tauri clipboard plugin (like paste) rather than the web
      // clipboard API: navigator.clipboard.writeText rejects on macOS/WKWebView
      // when the document isn't focused, silently dropping the copy. The
      // helper confirms the copy, or says why it did not happen (#8833).
      await copyTerminalOutput(content, writeClipboard);
    },
    [getTerminalContent]
  );

  const openTerminalInEditor = useCallback(
    (tabId: string, tabTitle: string) => {
      // Capture logical lines (rejoin hard wraps), matching "Save to file".
      const content = getTerminalContent(tabId, true);
      if (!content) return;

      const fileName = `${terminalOutputBaseName(tabTitle)}.txt`;
      const title = `${tabTitle || "Terminal"} (output)`;
      useAppStore.getState().openScratchEditorTab(title, fileName, content);
    },
    [getTerminalContent]
  );

  const getTerminalSelection = useCallback((tabId: string): string | undefined => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!xterm || !xterm.hasSelection()) return undefined;
    return xterm.getSelection();
  }, []);

  const clearTerminalSelection = useCallback((tabId: string) => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (xterm) xterm.clearSelection();
  }, []);

  const isMouseReportingActive = useCallback((tabId: string): boolean => {
    const xterm = xtermRegistryRef.current.get(tabId);
    return xterm !== undefined && xterm.modes.mouseTrackingMode !== "none";
  }, []);

  const selectAllInTerminal = useCallback((tabId: string) => {
    const xterm = xtermRegistryRef.current.get(tabId);
    if (xterm) xterm.selectAll();
  }, []);

  const copySelectionToClipboard = useCallback(
    async (tabId: string) => {
      const selection = getTerminalSelection(tabId);
      if (!selection) return;

      // See copyTerminalToClipboard: route through the OS clipboard so the copy
      // lands even when the window isn't focused (web clipboard rejects there).
      // A failed write raises the same toast as every other selection copy
      // (#8833); the selection stays, so the user still sees what was copied.
      await copyTerminalSelection(selection, {
        writeClipboard,
        clearSelection: () => {},
        reportError: reportCopySelectionFailure,
      });
    },
    [getTerminalSelection]
  );

  const getSessionId = useCallback((tabId: string): SessionId | undefined => {
    return sessionRegistryRef.current.get(tabId);
  }, []);

  const registerSession = useCallback((tabId: string, sessionId: SessionId) => {
    sessionRegistryRef.current.set(tabId, sessionId);
    useAppStore.getState().setTabSessionId(tabId, sessionId);
  }, []);

  const unregisterSession = useCallback((tabId: string) => {
    sessionRegistryRef.current.delete(tabId);
    useAppStore.getState().setTabSessionId(tabId, null);
  }, []);

  /**
   * The sessions a paste into `tabId` reaches. Broadcast fan-out (#1981): when
   * this tab is the active broadcast source, every connected target — matching
   * the onData fan-out and the context-menu paste path — not just the source.
   */
  const pasteTargets = useCallback(
    (tabId: string, sessionId: SessionId): Array<{ tabId: string; sessionId: SessionId }> => {
      const bcView = currentBroadcastView();
      if (!bcView.active || bcView.sourceTabId !== tabId) return [{ tabId, sessionId }];
      return useAppStore
        .getState()
        .getBroadcastTargetTabIds()
        .flatMap((targetTabId) => {
          const targetSessionId = getSessionId(targetTabId);
          return targetSessionId ? [{ tabId: targetTabId, sessionId: targetSessionId }] : [];
        });
    },
    [getSessionId]
  );

  const pasteToTerminal = useCallback(
    async (tabId: string, provided?: string) => {
      // The one input rule (#9117, inputReady.ts): no live session, or another
      // desktop / window took it over (#3368, the backend `send_input` guard
      // drops it too), and the paste is not sent. It says so instead of doing
      // nothing: the pane notice pulses and the screen reader hears it.
      const registered = sessionRegistryRef.current.get(tabId) ?? null;
      const sessionId = inputSessionOf(tabId, registered);
      const paused = inputPauseReason(tabId, sessionId);
      if (paused !== null || !sessionId) {
        nudgeInputPaused(tabId, paused ?? "ended", registryRef.current.get(tabId));
        return;
      }

      // Drop a bounced/duplicated paste trigger: on Windows a single right-click
      // can deliver the paste signal twice a few ms apart, pasting the clipboard
      // content twice. Ignore a second trigger for the same tab within the guard
      // window; keyed per tab so quick pastes into different tabs both apply
      // (#2595). All paste paths (right-click quick action, context-menu Paste,
      // Cmd/Ctrl+V) funnel through here, so guarding here covers every trigger.
      const now = clock.now();
      const lastPasteAt = lastPasteAtRef.current.get(tabId);
      const delta = lastPasteAt === undefined ? Infinity : now - lastPasteAt;
      if (lastPasteAt !== undefined && delta < PASTE_DEBOUNCE_MS) {
        // Diagnostic (#2595 remote-desktop follow-up): lets the maintainer confirm
        // on a real Windows Remote Desktop (mstsc) setup that the duplicate trigger
        // is being dropped, and see exactly how far apart the two triggers landed.
        // A sanctioned DEBUG LogViewer line.
        frontendLog("terminal_paste", `paste tab=${tabId} dropped duplicate, +${delta}ms`);
        return;
      }
      frontendLog(
        "terminal_paste",
        `paste tab=${tabId} accepted, +${delta === Infinity ? "inf" : delta}ms`
      );
      lastPasteAtRef.current.set(tabId, now);

      // Reserve the paste's place in each receiving session's input order now,
      // before the async clipboard read, so keys typed after the shortcut land
      // after the pasted text, as in a real terminal (#5026).
      const slots = new Map<SessionId, SessionInputSlot>();
      for (const target of pasteTargets(tabId, sessionId)) {
        slots.set(target.sessionId, reserveSessionInputSlot(target.sessionId, "paste"));
      }
      // Its place in a recording too (#5818), so it is recorded in that order.
      const recorded = useAppStore
        .getState()
        .reserveRecordedPaste(tabId, (then) => readTerminalPrompt(tabId, then));
      const releaseSlots = () => {
        slots.forEach((slot) => slot.cancel());
        recorded?.cancel();
      };

      // A clipboard that can't be read or holds no text (an image, copied
      // files) says so, once per accepted paste (#8833).
      const text = provided ?? (await readClipboardForPaste(readClipboard));
      if (!text) {
        releaseSlots();
        return;
      }

      const doPaste = async (pasted: string = text) => {
        // Bracket the payload per-terminal — bracketed-paste mode is a per-terminal
        // protocol state; line-ending normalization happens in the backend
        // send_input choke point, so paste only handles bracketing here.
        // Embedded paste markers never go out: inside a bracketed paste one
        // would end paste mode early and run the rest as typed keys (#7758).
        // Every paste path — broadcast fan-out included — goes through here.
        const pasteInto = (targetTabId: string, targetSessionId: SessionId) => {
          const xterm = xtermRegistryRef.current.get(targetTabId);
          const payload =
            xterm && xterm.modes.bracketedPasteMode
              ? bracketPaste(pasted)
              : stripPasteMarkers(pasted);
          // Recorded once, as it is sent to the terminal it was pasted into.
          if (targetTabId === tabId) recorded?.fill(payload);
          // A target that ended meanwhile drops its share of the paste (#5384).
          // Local echo of a serial target (#7110) is part of the send, so the
          // paste shows once, as it goes out.
          const send = () => {
            echoLocalInput(targetTabId, stripPasteMarkers(pasted));
            return sendInputDetached(targetSessionId, payload, "paste");
          };
          // Fill the reserved slot; a target that appeared since just queues.
          const slot = slots.get(targetSessionId);
          return slot ? slot.fill(send) : send();
        };
        try {
          await Promise.all(
            pasteTargets(tabId, sessionId).map((t) => pasteInto(t.tabId, t.sessionId))
          );
        } finally {
          // A target gone since the reservation must not keep its slot.
          releaseSlots();
        }
      };

      // The one paste safety check (#6748): every paste path reaches it here.
      // A multi-line paste from a broadcast source would run on every target at
      // once, so it always asks first and names the target count (#3443). Any
      // other confirmation from a broadcast source names the reach too (#9115).
      const targets = pasteTargets(tabId, sessionId);
      const broadcastTargetCount = broadcastPasteTargetCount(tabId, targets);
      const kind = pasteConfirmKind({
        text,
        bracketedPaste: targets.every(
          (t) => xtermRegistryRef.current.get(t.tabId)?.modes.bracketedPasteMode === true
        ),
        broadcastTargetCount,
        warnMultiLinePaste: currentSettingsView().warnMultiLinePaste ?? true,
      });
      if (kind !== "none") {
        // Keep the paste's place while the user decides; declining gives it up.
        slots.forEach((slot) => slot.extend(PASTE_CONFIRM_SLOT_MAX_MS));
        useAppStore
          .getState()
          .showLargePasteDialog(
            text.length,
            () => doPaste(),
            broadcastTargetCount || undefined,
            releaseSlots,
            {
              details: { kind, text, targetName: tabTitle(tabId) },
              onConfirmOneLine: () => doPaste(joinPasteLines(text)),
              onConfirmWithoutControlChars: () => doPaste(stripControlChars(text)),
            }
          );
      } else {
        await doPaste();
      }
    },
    [pasteTargets]
  );

  const sendInputToTerminal = useCallback(async (tabId: string, data: string): Promise<boolean> => {
    const sessionId = sessionRegistryRef.current.get(tabId);
    if (!sessionId) return false;
    await sendInput(sessionId, data);
    return true;
  }, []);

  // Expose the terminal-input seam to the macro playback service (#1675) so the
  // store's `playMacro` can inject through the same `send_input` choke point as
  // interactive typing, without holding a React ref. Cleared on unmount.
  useEffect(() => {
    registerTerminalInputInjector(sendInputToTerminal);
    // A scheduled run waits on this before typing into a tab it just opened
    // on a live session (#3527).
    registerTerminalReadyProbe((tabId) => sessionRegistryRef.current.has(tabId));
    // A refused run's Reclaim (#9029) wipes the screen as the overlay's does.
    registerTerminalWiper((tabId) => clearTerminal(tabId, { includeCursorLine: true }));
    return () => {
      registerTerminalInputInjector(null);
      registerTerminalReadyProbe(null);
      registerTerminalWiper(null);
    };
  }, [sendInputToTerminal, clearTerminal]);

  const registerSearchAddon = useCallback((tabId: string, addon: SearchAddon) => {
    searchAddonRegistryRef.current.set(tabId, addon);
    // A reconnect re-registers a fresh addon for the same tab; dispose the prior
    // subscription so we never leak a listener onto a disposed addon.
    searchResultsDisposableRef.current.get(tabId)?.dispose();
    const disposable = addon.onDidChangeResults((results) => {
      const listeners = searchResultsListenersRef.current.get(tabId);
      if (listeners) for (const listener of listeners) listener(results);
    });
    searchResultsDisposableRef.current.set(tabId, disposable);
  }, []);

  const onSearchResults = useCallback(
    (tabId: string, listener: (results: ISearchResultChangeEvent) => void): (() => void) => {
      let listeners = searchResultsListenersRef.current.get(tabId);
      if (!listeners) {
        listeners = new Set();
        searchResultsListenersRef.current.set(tabId, listeners);
      }
      listeners.add(listener);
      return () => {
        const set = searchResultsListenersRef.current.get(tabId);
        if (!set) return;
        set.delete(listener);
        if (set.size === 0) searchResultsListenersRef.current.delete(tabId);
      };
    },
    []
  );

  /** Clear the selection the last search step made, if it is still the selection. */
  const clearSearchOwnedSelection = useCallback((tabId: string) => {
    const owned = searchSelectionRef.current.get(tabId);
    searchSelectionRef.current.delete(tabId);
    const xterm = xtermRegistryRef.current.get(tabId);
    if (!owned || !xterm || !xterm.hasSelection()) return;
    if (selectionKey(xterm) === owned) xterm.clearSelection();
  }, []);

  /** Drop the mark over the current match (#8493). */
  const clearCurrentMatchMark = useCallback((tabId: string) => {
    currentMatchMarkRef.current.get(tabId)?.dispose();
    currentMatchMarkRef.current.delete(tabId);
  }, []);

  const runTabSearch = useCallback(
    (
      tabId: string,
      direction: "findNext" | "findPrevious",
      query: string,
      options?: ISearchOptions,
      step?: SearchStepOptions
    ): boolean => {
      const addon = searchAddonRegistryRef.current.get(tabId);
      if (!addon || !query) return false;
      clearCurrentMatchMark(tabId);
      if (!isValidSearchPattern(query, options)) clearSearchOwnedSelection(tabId);
      const found = runSearch(addon, direction, query, options, step);
      // Remember the match the addon just selected, so a later reset can tell
      // the search's selection apart from the user's own (#6552).
      const xterm = xtermRegistryRef.current.get(tabId);
      const key = found && xterm?.hasSelection() ? selectionKey(xterm) : undefined;
      if (key) searchSelectionRef.current.set(tabId, key);
      else searchSelectionRef.current.delete(tabId);
      // Mark the current match above the selection, so it never reads as a
      // plain selection (#8493).
      const mark = key && xterm ? decorateCurrentMatch(xterm) : undefined;
      if (mark) currentMatchMarkRef.current.set(tabId, mark);
      return found;
    },
    [clearSearchOwnedSelection, clearCurrentMatchMark]
  );

  const findNext = useCallback(
    (tabId: string, query: string, options?: ISearchOptions, step?: SearchStepOptions): boolean =>
      runTabSearch(tabId, "findNext", query, options, step),
    [runTabSearch]
  );

  const findPrevious = useCallback(
    (tabId: string, query: string, options?: ISearchOptions): boolean =>
      runTabSearch(tabId, "findPrevious", query, options),
    [runTabSearch]
  );

  const clearSearchDecorations = useCallback(
    (tabId: string, options?: { clearSearchSelection?: boolean }) => {
      const addon = searchAddonRegistryRef.current.get(tabId);
      if (addon) addon.clearDecorations();
      clearCurrentMatchMark(tabId);
      if (options?.clearSearchSelection) clearSearchOwnedSelection(tabId);
    },
    [clearSearchOwnedSelection, clearCurrentMatchMark]
  );

  const ctx = useMemo(
    () => ({
      register,
      unregister,
      onRegister,
      getElement,
      getTerminalHandles,
      focusTerminal,
      fitTerminal,
      clearTerminal,
      resetTerminal,
      getTerminalContent,
      scrollTerminal,
      getTerminalViewport,
      saveTerminalToFile,
      copyTerminalToClipboard,
      openTerminalInEditor,
      getTerminalSelection,
      clearTerminalSelection,
      isMouseReportingActive,
      selectAllInTerminal,
      copySelectionToClipboard,
      getSessionId,
      registerSession,
      unregisterSession,
      pasteToTerminal,
      sendInputToTerminal,
      registerSearchAddon,
      onSearchResults,
      findNext,
      findPrevious,
      clearSearchDecorations,
      parkingRef,
    }),
    [
      register,
      unregister,
      onRegister,
      getElement,
      getTerminalHandles,
      focusTerminal,
      fitTerminal,
      clearTerminal,
      resetTerminal,
      getTerminalContent,
      scrollTerminal,
      getTerminalViewport,
      saveTerminalToFile,
      copyTerminalToClipboard,
      openTerminalInEditor,
      getTerminalSelection,
      clearTerminalSelection,
      isMouseReportingActive,
      selectAllInTerminal,
      copySelectionToClipboard,
      getSessionId,
      registerSession,
      unregisterSession,
      pasteToTerminal,
      sendInputToTerminal,
      registerSearchAddon,
      onSearchResults,
      findNext,
      findPrevious,
      clearSearchDecorations,
    ]
  );

  return (
    <TerminalRegistryContext.Provider value={ctx}>
      {children}
      <div
        ref={parkingRef}
        data-terminal-parking=""
        style={{
          position: "fixed",
          left: "-10000px",
          top: "-10000px",
          width: "1px",
          height: "1px",
          overflow: "hidden",
          pointerEvents: "none",
        }}
      />
    </TerminalRegistryContext.Provider>
  );
}
