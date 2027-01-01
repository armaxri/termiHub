import type { IntentAck } from "@/services/transport";
import { comboboxOptionValues, isComboboxInput, pickComboboxOption } from "./comboboxSelect";
import type { SerialInputLines } from "@/types/generated/SerialInputLines";

import type { ProjectionDispatchRequest, ProjectionRecordingState } from "./projectionRecorder";
import type {
  BridgeCommand,
  BridgeResponse,
  ComposeCommand,
  CoverageChunk,
  DragModifiers,
  DragObservations,
  ForceHoverResult,
  FrontendLogRecord,
  JsErrorsResult,
  MeasuredBox,
  MeasuredElement,
  OsInputProbeResult,
  TerminalCellRow,
  TerminalInspection,
  TerminalMeasurement,
  PointTerminalCommand,
  PointTerminalResult,
  TerminalKeyCommand,
  TerminalOutputTap,
  TerminalWebglFrame,
  WindowGeometry,
} from "./protocol";
import { errorMessage } from "@/utils/errorMessage";
import { isComposableControl, replayComposition } from "./composition";
import { frontendDurableInfo } from "@/utils/frontendLog";
import { armInputProbe, hitTest, inputProbeEvents } from "./inputProbe";
import { FORCED_HOVER_STYLE_ID, clearForcedHover, forceHover } from "./forcedHover";
import { renderSettled } from "./renderSettled";
import { clock } from "@/utils/clock";
import { closeOpenTooltips } from "@/components/ui/Tooltip";

/**
 * The subset of {@link import("./projectionRecorder").ProjectionRecorder} the
 * dispatcher drives. Injected (not imported concretely) so unit tests supply a
 * fake transport-backed recorder and the live {@link import("./TestBridge").TestBridge}
 * wires the real one — mirroring how `resizeWindow`/`screenshot` are injected.
 */
export interface ProjectionApi {
  subscribe(region: string): Promise<ProjectionRecordingState>;
  dispatch(request: ProjectionDispatchRequest): Promise<IntentAck>;
  state(subscriptionId: string): ProjectionRecordingState;
  dropNext(subscriptionId: string, count: number): void;
  resync(subscriptionId: string): Promise<ProjectionRecordingState>;
  unsubscribe(subscriptionId: string): void;
}

/**
 * Dependencies the {@link dispatchCommand} function resolves commands against.
 *
 * Injecting these (rather than reaching for globals) keeps the dispatcher a pure,
 * unit-testable function: tests supply a DOM fragment and stub readers, while the
 * live {@link TestBridge} component wires in the real {@link TerminalRegistry} and
 * Zustand store.
 */
export interface BridgeDeps {
  /** Root node that `data-testid` selectors are resolved against. */
  root: ParentNode;
  /**
   * How long `click` / `doubleClick` wait for their target to mount and become
   * clickable before they fail with the reason (#6149), and how long `select` /
   * `selectOptions` wait for a listbox to open or close (#6353). Defaults to
   * {@link ACTION_TIMEOUT_MS}; unit tests shorten it.
   */
  actionTimeoutMs?: number;
  /**
   * Read a terminal's reconstructed logical-line text, or `undefined` when no
   * terminal is registered for `tabId`.
   */
  readTerminal: (tabId: string, joinFullWidthRows: boolean) => string | undefined;
  /**
   * Scroll a terminal's viewport by `lines` (negative = up) or to the bottom,
   * resolving to `true` when a terminal exists for `tabId`, `false` otherwise.
   */
  scrollTerminal: (tabId: string, lines: number, toBottom: boolean) => boolean;
  /**
   * Read a terminal's `{ viewportY, baseY }` scroll position, or `undefined`
   * when no terminal is registered for `tabId`.
   */
  getTerminalViewport: (tabId: string) => { viewportY: number; baseY: number } | undefined;
  /**
   * Read a terminal's OSC 133 marks and inline-image store (#4013), or
   * `undefined` when no terminal is registered for `tabId`. Optional — absent,
   * the `inspectTerminal` verb fails with a clear "not available" error.
   */
  inspectTerminal?: (tabId: string) => TerminalInspection | undefined;
  /**
   * Read a terminal's buffer cell model (#3059) — every row containing
   * `contains`, or the viewport rows when it is omitted — or `undefined` when no
   * terminal is registered for `tabId`. Optional — absent, the
   * `readTerminalCells` verb fails with a clear "not available" error.
   */
  readTerminalCells?: (tabId: string, contains?: string) => TerminalCellRow[] | undefined;
  /**
   * The hidden input textarea of the terminal in `tabId` (where a real IME
   * composes), or `undefined` when no terminal is registered. Optional — absent,
   * the `compose` verb can only target a `testId`.
   */
  getTerminalInputElement?: (tabId: string) => HTMLTextAreaElement | undefined;
  /**
   * Read a terminal's real render-path measurements (#2988), or `undefined`
   * when no terminal is registered for `tabId`. Optional — absent, the
   * `measureTerminal` verb fails with a clear "not available" error.
   */
  measureTerminal?: (tabId: string) => TerminalMeasurement | undefined;
  /**
   * Hover or click one cell of a terminal with the mouse (#8871, #8940): the
   * result, an error naming why it could not, or `undefined` when no terminal
   * is registered for `tabId`. Optional — absent, `pointTerminal` fails with a
   * clear "not available" error.
   */
  pointTerminal?: (
    tabId: string,
    command: PointTerminalCommand
  ) => PointTerminalResult | { error: string } | undefined;
  /**
   * Force a WebGL context loss on a terminal's renderer (#2988): `true` when a
   * live context was lost, `false` when it has none, `undefined` when no
   * terminal is registered for `tabId`. Optional like `measureTerminal`.
   */
  loseTerminalWebglContext?: (tabId: string) => boolean | undefined;
  /**
   * Read back the pixels a terminal's WebGL renderer drew (#4970): `null` on
   * the DOM renderer, `undefined` when no terminal is registered for the tab.
   */
  readTerminalWebglFrame?: (
    tabId: string,
    repaint: boolean
  ) => Promise<TerminalWebglFrame | null> | undefined;
  /**
   * The raw output stream recorded for `tabId` (#4931), or `undefined` when
   * the tab was never tapped. Optional — absent, `readTerminalOutput` fails
   * with a clear "not available" error.
   */
  readTerminalOutput?: (tabId: string) => TerminalOutputTap | undefined;
  /**
   * The frontend Log Viewer's retained history, oldest first (#4931).
   * Optional — absent, `readFrontendLog` fails with a clear error.
   */
  readFrontendLog?: () => FrontendLogRecord[];
  /**
   * The page's JavaScript error buffer from `since` on (#5364). Optional —
   * absent, `getJsErrors` fails with a clear error.
   */
  readJsErrors?: (since?: number) => JsErrorsResult;
  /** The currently active terminal tab id, or `undefined` when none is focused. */
  getActiveTabId: () => string | undefined;
  /** A snapshot of the app store state for introspection. */
  getState: () => Record<string, unknown>;
  /**
   * Write `text` into the backend session bound to `tabId`, resolving to `true`
   * when a session was found and the input was sent, or `false` when no session
   * is registered for the tab. Routes through the session's `send_input` choke
   * point so line-ending normalization applies, exactly like interactive typing.
   */
  sendTerminalInput: (tabId: string, text: string) => Promise<boolean>;
  /**
   * Resize the application window to `width` × `height` logical pixels, rejecting
   * if the platform window is unavailable. The live {@link TestBridge} wires this
   * to Tauri's `getCurrentWindow().setSize(...)`; unit tests supply a stub.
   */
  resizeWindow: (width: number, height: number) => Promise<void>;
  /**
   * Capture a PNG screenshot of the rendered app as a `data:image/png;base64,…`
   * URL, rejecting if capture is unavailable. The live {@link TestBridge} wires
   * this to a DOM rasterizer; unit tests supply a stub.
   */
  screenshot: () => Promise<string>;
  /**
   * Emit a Tauri event with `payload` into the running app, rejecting if the
   * event bus is unavailable or test mode is off. The live {@link TestBridge}
   * wires this to Tauri's `emit(...)` behind a test-mode re-check; unit tests
   * supply a stub. This is the bridge's only non-DOM injection path — see
   * {@link EmitEventCommand} for why it exists.
   */
  emitEvent: (event: string, payload: unknown) => Promise<void>;
  /**
   * Abruptly sever a connected agent's transport in-process (#2573) to drive the
   * automated agent-reconnect UI grade (#2574), resolving to `true` when a live
   * agent received the sever and `false` for an unknown/dead one. The live
   * {@link import("./TestBridge").TestBridge} wires this to the test-bridge-gated
   * `test_sever_agent_transport` Tauri command behind a test-mode re-check; unit
   * tests supply a stub. Optional — absent outside the harness, so the
   * `severAgentTransport` verb then fails with a clear "not available" error.
   */
  severAgentTransport?: (agentId: string) => Promise<boolean>;
  /**
   * Read a direct serial session's DSR / CTS / CD / RI input lines from the
   * device (#6770), or `null` when the session has no serial line control. The
   * live {@link import("./TestBridge").TestBridge} wires this to the read-only
   * `get_serial_input_lines` Tauri command; unit tests supply a stub. Optional,
   * so the `readSerialInputLines` verb fails with a clear "not available" error
   * where it is not wired.
   */
  readSerialInputLines?: (sessionId: string) => Promise<SerialInputLines | null>;
  /**
   * Request this window's close through the same `close-requested` path the OS
   * close button takes (multi-window journeys, #3720). The live
   * {@link import("./TestBridge").TestBridge} defers Tauri's
   * `getCurrentWindow().close()` until after the response is sent; unit tests
   * supply a stub. Optional — absent outside the harness, so the `closeWindow`
   * verb then fails with a clear "not available" error.
   */
  closeWindow?: () => Promise<void>;
  /**
   * List the app's open native windows from the backend registry (`list_windows`,
   * #1900). Optional — absent outside the harness, so the `listWindows` verb then
   * fails with a clear "not available" error.
   */
  listWindows?: () => Promise<unknown>;
  /**
   * Read this window's outer/inner rect, scale factor and every monitor's work
   * area in physical pixels (#7064). Optional — absent outside the harness, so
   * the `windowGeometry` verb then fails with a clear "not available" error.
   */
  windowGeometry?: () => Promise<WindowGeometry>;
  /**
   * Move this window's outer top-left corner to physical `(x, y)` through the
   * test-bridge-only `test_move_window` command (#7064). Optional — absent
   * outside the harness, so the `moveWindow` verb then fails with "not available".
   */
  moveWindow?: (x: number, y: number) => Promise<void>;
  /**
   * Read the frontend's Istanbul coverage object (`window.__coverage__`, #3657),
   * or `undefined` when the build is not instrumented. Optional — absent, the
   * `readCoverage` verb returns `null` just as an uninstrumented build does.
   */
  getCoverage?: () => unknown;
  /**
   * Quit the app via the test-bridge-only `test_exit_app` command (#3657) so an
   * instrumented backend flushes its coverage profile. The live
   * {@link import("./TestBridge").TestBridge} defers the call until after the
   * response is sent. Optional — absent outside the harness, so the `exitApp`
   * verb then fails with a clear "not available" error.
   */
  exitApp?: () => Promise<void>;
  /**
   * Pre-program the next native `kind` dialog's result (#4122): grant fs access
   * to `path` through the test-bridge-only `test_allow_dialog_path` command, then
   * queue it in `@/services/nativeDialog` (`null` = a cancel). Optional — absent
   * outside the harness, so the `stubNativeDialog` verb then fails with a clear
   * "not available" error.
   */
  stubNativeDialog?: (kind: "open" | "save", path: string | null) => Promise<void>;
  /**
   * Drive the projection substrate (#2149) for the assertion harness (#2164):
   * subscribe to a region and record its pushed frames, dispatch intents, force
   * a gap, resync. The live {@link import("./TestBridge").TestBridge} wires a
   * {@link import("./projectionRecorder").ProjectionRecorder} over the real
   * transport; unit tests supply a fake. Optional — absent outside the harness,
   * so the `projection*` verbs then fail with a clear "not available" error
   * rather than throw.
   */
  projection?: ProjectionApi;
  /**
   * Dismiss every toast through the toast hub (#6277). A click whose target
   * lies under a toast without a close button (a loading toast) uses it.
   */
  dismissToasts?: () => void;
}

/**
 * Resolve an element by its `data-testid`, escaping the value for the selector.
 *
 * Several elements can share a testid: a background tab keeps its editor
 * mounted but hidden, with the same field testids as the editor on screen
 * (#6319). A user acts on the one they see, so the first shown match wins; when
 * none is shown, the first match is returned so the verb reports why it fails.
 */
function findByTestId(root: ParentNode, testId: string): Element | null {
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(testId)
      : testId.replace(/["\\]/g, "\\$&");
  const matches = root.querySelectorAll(`[data-testid="${escaped}"]`);
  if (matches.length <= 1) return matches[0] ?? null;
  return Array.from(matches).find(isShown) ?? matches[0];
}

/**
 * Whether `el` is part of what is shown: not inside a `hidden` or undisplayed
 * subtree. Uses `checkVisibility` where the engine has it, else walks up.
 */
function isShown(el: Element): boolean {
  if (typeof el.checkVisibility === "function") return el.checkVisibility();
  const view = el.ownerDocument.defaultView;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node.hasAttribute("hidden")) return false;
    if (view && view.getComputedStyle(node).display === "none") return false;
  }
  return true;
}

/** How long a click waits for its target to mount and become clickable (#6149). */
export const ACTION_TIMEOUT_MS = 2000;
/** The interval of that wait. */
const ACTION_POLL_MS = 25;
/** How often that wait retries revealing a hover-only control (cloning rules is not free). */
const HOVER_RETRY_MS = 250;

/** A short description of an element for an error: its testid, or tag and class. */
function describeElement(el: Element): string {
  const testId = el.getAttribute("data-testid");
  if (testId) return `data-testid="${testId}"`;
  const cls =
    typeof el.className === "string" && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).join(".")}`
      : "";
  return `<${el.tagName.toLowerCase()}${cls}>`;
}

/**
 * Why a user could not click `el` now, or `null` when they could (#6149).
 *
 * Disabled (natively or by a disabled fieldset), `aria-disabled="true"` and
 * `inert` are always checked. Size and cover need a layout, so they are
 * checked only where the document can hit-test (`elementFromPoint`; jsdom
 * cannot): a target with no size is hidden, and the element at its centre must
 * be the target, inside it, or the label that activates it.
 */
function clickBlocker(el: Element): string | null {
  if (el.matches(":disabled")) return "it is disabled";
  if (el.getAttribute("aria-disabled") === "true") return "it is aria-disabled";
  if (el.closest("[inert]")) return "it is inside an inert region";
  const doc = el.ownerDocument;
  if (typeof doc?.elementFromPoint !== "function") return null;
  if (!hasLayout(el)) return "it has no size (hidden)";
  let { x, y } = centerOf(el);
  const view = doc.defaultView;
  if (view && (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight)) {
    (el as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
    ({ x, y } = centerOf(el));
  }
  let hit = doc.elementFromPoint(x, y);
  if (hit && !hitsTarget(el, hit)) {
    // Clipped by a scroll container (a form below its visible part reads as
    // covered by the action bar under its edge): a user scrolls to it first,
    // so scroll it into its container and look again (#6218). A real cover
    // (a scrim, a dialog) is still there after the scroll.
    (el as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
    ({ x, y } = centerOf(el));
    hit = doc.elementFromPoint(x, y);
  }
  // Outside the viewport even after scrolling: nothing to hit-test against.
  if (!hit || hitsTarget(el, hit)) return null;
  // The hit is the target's own scroll container (#6260): WebKitGTK answers
  // `elementFromPoint` with the scroller for points in the hit area of its
  // overlay scrollbar, which lies over the lower edge of a tab in the
  // overflowing tab strip. Probe the target's upper middle, where a user's
  // click lands on it, before calling it covered.
  const ownScroller = hit.contains(el) && isScroller(hit);
  if (ownScroller) {
    const r = (el as HTMLElement).getBoundingClientRect();
    const probe = doc.elementFromPoint(x, r.top + r.height / 4);
    if (probe && hitsTarget(el, probe)) return null;
  }
  return (
    `it is covered at its centre (${Math.round(x)},${Math.round(y)}) by ` +
    `${describeElement(hit)} [${describeRect(hit)}]` +
    (ownScroller ? " (it hit its own scroll container)" : "") +
    `; the target is at [${describeRect(el)}]` +
    coverContext(el)
  );
}

/** Whether `el` scrolls its content (it overflows on either axis). */
function isScroller(el: Element): boolean {
  return el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
}

/**
 * Extra evidence for a cover error (#6260): why the target itself may not take
 * the hit (hidden or not hit-testable) and which dialogs and menus are open.
 * A dialog's footer hides while another modal is open over it (#6183), so the
 * open modals and their `data-covered` say which one is in the way.
 */
function coverContext(el: Element): string {
  const parts: string[] = [];
  const view = el.ownerDocument.defaultView;
  if (view) {
    const style = view.getComputedStyle(el);
    if (style.visibility !== "visible") parts.push(`target visibility: ${style.visibility}`);
    if (style.pointerEvents === "none") parts.push("target pointer-events: none");
  }
  const outside = outsideItsModal(el);
  if (outside) parts.push(outside);
  const modals = [...el.ownerDocument.querySelectorAll(".ui-modal")].map(
    (m) =>
      `${describeElement(m)}${m.hasAttribute("data-covered") ? " data-covered" : ""} [${describeRect(m)}]`
  );
  if (modals.length > 0) parts.push(`open modals (oldest first): ${modals.join(", ")}`);
  const menus = openMenus(el.ownerDocument).map((m) => describeElement(m));
  if (menus.length > 0) parts.push(`open menus: ${menus.join(", ")}`);
  return parts.length > 0 ? `; ${parts.join("; ")}` : "";
}

/**
 * Whether `el` lies (partly) outside the dialog that holds it, and where
 * (#6260): a footer action pushed past the dialog's edge is under the overlay,
 * so the cover is the dialog's own layout, not another modal.
 */
function outsideItsModal(el: Element): string | null {
  const modal = el.closest(".ui-modal");
  if (!modal) return null;
  const t = el.getBoundingClientRect();
  const m = modal.getBoundingClientRect();
  if (m.width === 0 && m.height === 0) return null;
  const inside = t.left >= m.left && t.top >= m.top && t.right <= m.right && t.bottom <= m.bottom;
  return inside
    ? null
    : `target lies outside its dialog ${describeElement(modal)} [${describeRect(modal)}]`;
}

/**
 * Open Radix menus (dropdown, context, submenu) and `Select` listboxes. A
 * modal one makes the page under it inert (`pointer-events: none` on the
 * body). The panes' own `role="listbox"` file lists are not popups, so match
 * the Radix markers, not the role alone.
 */
const OPEN_MENU_SELECTOR =
  '[data-radix-menu-content][data-state="open"], [role="listbox"].ui-select__content[data-state="open"]';

/** The open Radix menus and `Select` listboxes, in document order. */
function openMenus(doc: Document): Element[] {
  return [...doc.querySelectorAll(OPEN_MENU_SELECTOR)];
}

/** Whether a {@link clickBlocker} reason could be a control shown only on hover. */
function mayBeHoverReveal(reason: string): boolean {
  return reason.startsWith("it has no size") || reason.startsWith("it is covered");
}

/** The element matching `selector` that lies over `el`'s centre, or `null`. */
function coveringElement(el: Element, selector: string): Element | null {
  const doc = el.ownerDocument;
  if (typeof doc?.elementFromPoint !== "function" || !hasLayout(el)) return null;
  const { x, y } = centerOf(el);
  return doc.elementFromPoint(x, y)?.closest(selector) ?? null;
}

/** The toast stack: sonner's toaster and toasts, and the hub's region around them. */
const TOAST_STACK_SELECTOR =
  '[data-testid="toast-region"], [data-sonner-toaster], [data-sonner-toast]';

/**
 * Take a transient cover off `el` the way a user gets past it (#6256, #6260),
 * and say whether there was one. A toast is transient: a user waits for it or
 * closes it, then clicks the control underneath; the reopen-tab offer lasts six
 * seconds and an error toast stays until closed, both longer than the click's
 * wait. So:
 * - a toast: its close button, or, for a toast without one (a loading toast
 *   that lasts as long as its transfer), the toast hub's dismiss;
 * - a tooltip left open by an earlier click on a neighbouring control: a
 *   user's pointer leaving that control closes it.
 */
function dismissTransientCover(el: Element, deps: BridgeDeps): boolean {
  const toast = coveringElement(el, "[data-sonner-toast]");
  // A control of the toast stack itself (a toast's own button, the "+N more"
  // row's "Dismiss all") under a neighbouring toast is never got past by
  // dismissing that toast: the stack is what it acts on, and the hub's dismiss
  // would take the whole stack, the target with it (#10012). The cover is a
  // toast sliding in; the click waits for it to settle instead.
  if (toast && el.closest(TOAST_STACK_SELECTOR)) return false;
  if (toast) {
    const close = toast.querySelector<HTMLElement>("[data-close-button]");
    if (close) close.click();
    else deps.dismissToasts?.();
    return true;
  }
  if (coveringElement(el, TOOLTIP_SELECTOR)) {
    closeOpenTooltips();
    return true;
  }
  return false;
}

/** The visible content box of a shown design-system tooltip. */
const TOOLTIP_SELECTOR = ".ui-tooltip__content";

/** Whether a click at `hit` reaches `el`: itself, inside it, or its label. */
function hitsTarget(el: Element, hit: Element): boolean {
  if (hit === el || el.contains(hit)) return true;
  const labels = (el as HTMLInputElement).labels;
  return (
    hit instanceof HTMLLabelElement &&
    (hit.contains(el) || (labels !== null && labels !== undefined && [...labels].includes(hit)))
  );
}

/**
 * Resolve the click target, waiting up to `timeoutMs` for it to mount and
 * become clickable (#6149). `force` takes the element as it is. Fails with the
 * last reason when the wait runs out.
 *
 * Two covers a user gets past on the way to the control are handled as the user
 * would (#6256):
 * - A control shown only while its row is hovered (`display: none` or
 *   `pointer-events: none` until `:hover`) is revealed with a forced hover of
 *   the target and its ancestors, like moving the pointer onto it. `hovered`
 *   tells the caller to clear that hover after the click. A hover a test forced
 *   itself is left alone.
 * - A toast or a tooltip over the control is dismissed
 *   ({@link dismissTransientCover}).
 */
async function actionableTarget(
  deps: BridgeDeps,
  testId: string,
  force: boolean | undefined
): Promise<{ el: Element; hovered: boolean } | { error: string }> {
  const deadline = clock.now() + (deps.actionTimeoutMs ?? ACTION_TIMEOUT_MS);
  let nextHoverTry = 0;
  for (;;) {
    const el = findByTestId(deps.root, testId);
    let reason = el ? (force ? null : clickBlocker(el)) : null;
    if (el && reason === null) return { el, hovered: false };
    if (el && reason !== null) {
      const dismissed = dismissTransientCover(el, deps);
      const doc = el.ownerDocument;
      if (
        !dismissed &&
        mayBeHoverReveal(reason) &&
        clock.now() >= nextHoverTry &&
        !doc.getElementById(FORCED_HOVER_STYLE_ID)
      ) {
        nextHoverTry = clock.now() + HOVER_RETRY_MS;
        forceHover(el);
        const hoveredReason = clickBlocker(el);
        if (hoveredReason === null) return { el, hovered: true };
        clearForcedHover(doc);
        reason = hoveredReason;
      }
    }
    if (clock.now() >= deadline) {
      return {
        error: el
          ? `element data-testid="${testId}" cannot be clicked: ${reason} ` +
            `(pass force to click it anyway)`
          : `no element with data-testid="${testId}"`,
      };
    }
    await new Promise((resolve) => clock.setTimeout(resolve, ACTION_POLL_MS));
  }
}

/**
 * Find `testId`, waiting up to the action deadline for it to mount — the same
 * wait a click gives its target ({@link actionableTarget}), without the
 * clickability checks. `null` when it never mounts.
 */
async function mountedTarget(deps: BridgeDeps, testId: string): Promise<Element | null> {
  const deadline = clock.now() + (deps.actionTimeoutMs ?? ACTION_TIMEOUT_MS);
  for (;;) {
    const el = findByTestId(deps.root, testId);
    if (el || clock.now() >= deadline) return el;
    await new Promise((resolve) => clock.setTimeout(resolve, ACTION_POLL_MS));
  }
}

/** Whether `el` is a contenteditable element (jsdom has no `isContentEditable`). */
function isContentEditable(el: Element): boolean {
  const host = el.closest("[contenteditable]");
  const value = host?.getAttribute("contenteditable");
  return host !== null && value !== "false";
}

/** The owning document of a bridge root (which may itself be a `Document`). */
function ownerDocument(root: ParentNode): Document {
  return root instanceof Document ? root : ((root as Element).ownerDocument ?? document);
}

/** Dispatch a bubbling, cancelable mouse event carrying viewport coordinates. */
function dispatchMouse(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number,
  buttons?: number
): void {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...(buttons !== undefined ? { buttons } : {}),
      clientX,
      clientY,
    })
  );
}

/** The viewport-center of an element, used as the anchor for pointer gestures. */
function centerOf(el: Element): { x: number; y: number } {
  const rect = (el as HTMLElement).getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** A rect as `left,top WxH`, rounded, for a diagnostic log line. */
function describeRect(el: Element): string {
  const r = (el as HTMLElement).getBoundingClientRect();
  return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
}

/** Whether an element has a laid-out box (jsdom and detached nodes report 0x0). */
function hasLayout(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

/**
 * The `dragTo` source and target are both laid out and their centers coincide —
 * the target sits exactly on top of the source. A drag between them has no
 * direction and no distance (#4110).
 */
function centersCoincide(from: Element, to: Element): boolean {
  if (!hasLayout(from) || !hasLayout(to)) return false;
  const a = centerOf(from);
  const b = centerOf(to);
  return Math.hypot(b.x - a.x, b.y - a.y) < 1;
}

/**
 * How many frames `dragTo` waits for a source and target whose centers coincide
 * to separate before it drags anyway. A virtualized list re-laying out (a filter
 * just applied, a re-list landing) can briefly report two rows at the same spot.
 */
const DRAG_OVERLAP_SETTLE_FRAMES = 30;

/**
 * The attribute a drop target sets to `"true"` while @dnd-kit reports the drag
 * over it (`useDroppable().isOver`), and to `"false"` otherwise. The
 * `PanelDropZone` edge/center overlays carry it (#5268).
 */
const DROP_OVER_ATTR = "data-drop-over";

/**
 * How many frames `dragTo` waits, after its last move, for a target that
 * declares {@link DROP_OVER_ATTR} to report the drag over it before releasing.
 *
 * @dnd-kit does not read the drop target from the release point. It reads the
 * `over` it last *committed*, and committing a new `over` takes two React
 * renders after the move that reached the target (the move's render computes
 * the collision, a passive effect stores it as state, a second render publishes
 * it to the sensor). On a loaded runner that can outlast the one frame `dragTo`
 * yields per move, so a release right after the last move ended the drag on the
 * zone the *previous* step crossed. For an edge drop that is the source panel's
 * own center, a silent no-op (#5268).
 */
const DROP_OVER_SETTLE_FRAMES = 30;

/**
 * Wait until the drop target reports the drag over it, for targets that declare
 * {@link DROP_OVER_ATTR}. Re-resolves the target each frame in case it remounts.
 * Returns `null` for a target without the attribute (nothing to wait for), else
 * whether it reported over and how many frames that took.
 */
async function settleDropOver(
  root: ParentNode,
  testId: string,
  fallback: Element
): Promise<{ over: boolean; frames: number } | null> {
  let el = findByTestId(root, testId) ?? fallback;
  if (!el.hasAttribute(DROP_OVER_ATTR)) return null;
  let frames = 0;
  while (el.getAttribute(DROP_OVER_ATTR) !== "true" && frames < DROP_OVER_SETTLE_FRAMES) {
    await nextFrame();
    frames++;
    el = findByTestId(root, testId) ?? el;
  }
  return { over: el.getAttribute(DROP_OVER_ATTR) === "true", frames };
}

/** Durable log target for the bridge's own drag diagnostics (#4110). */
const DRAG_LOG_TARGET = "test_bridge";

/** The `*Key` flags of a pointer/mouse event for a held {@link DragModifiers} set. */
function modifierInit(modifiers?: DragModifiers): EventModifierInit {
  return {
    altKey: modifiers?.alt === true,
    ctrlKey: modifiers?.ctrl === true,
    shiftKey: modifiers?.shift === true,
    metaKey: modifiers?.meta === true,
  };
}

/**
 * Snapshot the elements a `dragTo` was asked to `observe` while its pointer is
 * still held over the target: the mid-drag UI (drop-target highlight, drag
 * chip) disappears with the release, so it can only be read from inside the
 * gesture.
 */
function observeElements(root: ParentNode, testIds: string[]): DragObservations {
  const observed: DragObservations = {};
  for (const testId of testIds) {
    const el = findByTestId(root, testId);
    observed[testId] = el
      ? {
          exists: true,
          text: el.textContent,
          attributes: Object.fromEntries(
            el.getAttributeNames().map((name) => [name, el.getAttribute(name) ?? ""])
          ),
        }
      : { exists: false, text: null, attributes: {} };
  }
  return observed;
}

/** Dispatch a bubbling pointer event (falls back to MouseEvent where unavailable). */
function dispatchPointer(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number,
  buttons?: number,
  modifiers?: DragModifiers
): void {
  const Ctor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  target.dispatchEvent(
    new Ctor(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...(buttons !== undefined ? { buttons } : {}),
      ...modifierInit(modifiers),
      clientX,
      clientY,
      // `pointerType: "mouse"`: a real mouse gesture. Left empty, Radix's
      // ContextMenu trigger treats the press as touch/pen and arms its 700ms
      // long-press timer — cleared only by moves on the trigger itself, not the
      // document moves a drag dispatches — so a drag slower than 700ms (a busy
      // Windows runner) popped the row AND pane context menus mid-drag (#4017).
      ...(Ctor === PointerEvent ? { pointerId: 1, isPrimary: true, pointerType: "mouse" } : {}),
    } as PointerEventInit)
  );
}

/**
 * Fire the realistic pointer→mouse→click sequence a real click produces.
 *
 * A bare `element.click()` only fires a `click` event, which libraries that open
 * on pointerdown (Radix dropdown/menu triggers used across the app) ignore — so
 * menus never open. Radix dedups the trailing click on a pointerdown-opened
 * trigger, so plain onClick handlers and menu triggers both behave correctly.
 * Shared by the `click` and `doubleClick` verbs.
 */
function clickSequence(el: Element, x: number, y: number): void {
  // `buttons` mirrors a real left click: held (1) on the press, released (0) on
  // the release. Handlers that read the pressed-button mask rather than `button`
  // (the remote-desktop canvas forwards `e.buttons` as the remote button state)
  // otherwise see a press with nothing held — a bare pointer move (#4004).
  dispatchPointer(el, "pointerdown", x, y, 1);
  dispatchMouse(el, "mousedown", x, y, 1);
  dispatchPointer(el, "pointerup", x, y, 0);
  dispatchMouse(el, "mouseup", x, y, 0);
  (el as HTMLElement).click();
}

/**
 * Open the design-system {@link Select} behind `trigger`; a trigger whose
 * listbox is already open is left alone.
 *
 * Radix Select opens reliably on keyboard activation across both a real WebView
 * and jsdom (its pointerdown-to-open path depends on pointer-capture APIs that
 * behave inconsistently), so focus + Enter.
 */
function openRadixListbox(trigger: Element): void {
  if (trigger.getAttribute("data-state") === "open") return;
  (trigger as HTMLElement).focus();
  trigger.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
  );
}

/** Whether `trigger` is mounted and accepts input (Radix ignores a disabled one). */
function triggerEnabled(trigger: Element): boolean {
  return (
    trigger.isConnected &&
    !trigger.hasAttribute("disabled") &&
    !trigger.hasAttribute("data-disabled")
  );
}

/** How many times one select verb presses Enter on a trigger whose listbox stays shut. */
const MAX_OPEN_ATTEMPTS = 3;

/**
 * Open `trigger`'s listbox and poll `ready` once per frame until it answers,
 * re-opening a listbox that stays shut (#6353).
 *
 * On a contended Windows WebView the first Enter can land while the trigger
 * is still disabled, or while the editor around it is still settling, so the
 * listbox opens and is dismissed at once (Radix hands focus back to the
 * trigger) or never opens at all: the nightly saw `data-state=closed` with
 * focus on the trigger. So wait for an enabled trigger before pressing Enter,
 * and when the trigger is still closed a slice of the budget later, look the
 * trigger up again (React may have replaced it) and press Enter once more. An
 * open listbox is never pressed again: the verb then only waits for `ready`.
 * Radix portals listbox content asynchronously, and on a contended CI webview
 * that can take longer than a fixed frame count; the live Python bridge issues
 * a single command with no retry, so waiting here is what makes one call
 * sufficient. Returns what `ready` answered, or `null`, with the presses made.
 */
async function openRadixListboxUntil<T>(
  root: ParentNode,
  testId: string,
  trigger: Element,
  ready: () => T | null,
  budgetMs: number
): Promise<{ found: T | null; attempts: number }> {
  const doc = ownerDocument(root);
  const deadline = clock.now() + budgetMs;
  const reopenAfterMs = Math.max(1, Math.floor(budgetMs / (MAX_OPEN_ATTEMPTS + 1)));
  let current = trigger;
  let attempts = 0;
  let lastAttempt = -Infinity;
  for (;;) {
    const found = ready();
    if (found) return { found, attempts };
    const now = clock.now();
    if (now >= deadline) return { found: null, attempts };
    if (!current.isConnected) current = findByTestId(root, testId) ?? current;
    const shut = current.getAttribute("data-state") !== "open" && !listboxOf(current, doc);
    if (
      shut &&
      attempts < MAX_OPEN_ATTEMPTS &&
      now - lastAttempt >= reopenAfterMs &&
      triggerEnabled(current)
    ) {
      openRadixListbox(current);
      attempts++;
      lastAttempt = now;
    }
    await nextFrame();
  }
}

/** The open design-system `Select` listbox in `doc`, or `null`. */
function openListbox(doc: Document): Element | null {
  return doc.querySelector('[role="listbox"].ui-select__content[data-state="open"]');
}

/**
 * The open listbox of `trigger` itself, or `null`. Radix points the trigger's
 * `aria-controls` at its content, so another select's listbox never answers
 * for this one; a trigger without it (a hand-built test double) falls back to
 * any open listbox.
 */
function listboxOf(trigger: Element, doc: Document): Element | null {
  const id = trigger.getAttribute("aria-controls");
  if (!id) return openListbox(doc);
  const content = doc.getElementById(id);
  return content?.matches('[role="listbox"][data-state="open"]') ? content : null;
}

/** Dispatch the Escape a user presses on an open listbox. */
function pressEscapeOn(listbox: Element): void {
  listbox.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      bubbles: true,
      cancelable: true,
    })
  );
}

/**
 * Close `trigger`'s open listbox with Escape aimed at the listbox itself and
 * wait until it is gone, so the next command finds the page live again (#6353).
 *
 * Radix dismisses the listbox from a document-level listener and marks the
 * Escape handled, so an editor around the trigger does not also take it as
 * "cancel" (#6277). That listener is attached in an effect after the listbox
 * mounts; an Escape that arrives first is lost and the listbox stays open, the
 * page under it inert. So while the listbox is still open, press Escape again,
 * once per frame, until it closes or the budget runs out. With no listbox open
 * nothing is pressed: an Escape on the focused element would cancel the editor.
 * Returns whether the listbox is closed.
 */
async function closeListboxOf(trigger: Element, doc: Document, budgetMs: number): Promise<boolean> {
  const deadline = clock.now() + budgetMs;
  for (;;) {
    const listbox = listboxOf(trigger, doc);
    if (!listbox) return true;
    if (clock.now() >= deadline) return false;
    pressEscapeOn(listbox);
    await nextFrame();
  }
}

/**
 * Every option value the design-system {@link Select} behind `trigger` offers
 * (#6277), read without choosing one: open the listbox, read its items, close
 * it again. A probe that selected each candidate instead changed the form and
 * made an editor dirty. Returns once the listbox has closed again, so the next
 * click is not refused as covered by the inert page (#6353).
 */
async function radixOptionValues(
  root: ParentNode,
  trigger: Element,
  testId: string,
  budgetMs: number
): Promise<string[] | string> {
  const doc = ownerDocument(root);
  const { found: listbox, attempts } = await openRadixListboxUntil(
    root,
    testId,
    trigger,
    () => listboxOf(findByTestId(root, testId) ?? trigger, doc),
    budgetMs
  );
  if (!listbox) return `did not open after ${attempts} attempt(s)`;
  // The items mount with the listbox; give them one more frame to render.
  await nextFrame();
  const values = [...listbox.querySelectorAll(".ui-select__item[data-value]")].map(
    (item) => item.getAttribute("data-value") ?? ""
  );
  return (await closeListboxOf(trigger, doc, budgetMs)) ? values : "did not close";
}

/**
 * What the page looked like when `select` gave up on an option (#6353): the
 * nightly's "option not found" alone cannot tell a listbox that never opened
 * from one that opened without the option, or a trigger React replaced while
 * the verb held it. Read before the listbox is closed again.
 */
function describeMissingOption(
  root: ParentNode,
  trigger: Element,
  testId: string,
  attempts: number
): string {
  const doc = ownerDocument(root);
  const own = listboxOf(trigger, doc);
  const listbox = own
    ? `open, offers [${[...own.querySelectorAll(".ui-select__item[data-value]")]
        .map((item) => item.getAttribute("data-value") ?? "")
        .join(", ")}]`
    : "not open";
  const others = openMenus(doc).filter((el) => el !== own).length;
  const current = findByTestId(root, testId);
  const triggerState = !trigger.isConnected
    ? "detached"
    : current !== trigger
      ? "replaced"
      : `data-state=${trigger.getAttribute("data-state") ?? "none"}` +
        (trigger.hasAttribute("disabled") || trigger.hasAttribute("data-disabled")
          ? ", disabled"
          : "");
  const active = doc.activeElement;
  const focus =
    active === trigger
      ? "the trigger"
      : (active?.getAttribute("data-testid") ?? active?.tagName.toLowerCase() ?? "none");
  return (
    `listbox ${listbox}; ${others} other menu(s) open; trigger ${triggerState}; ` +
    `focus on ${focus}; ${attempts} open attempt(s)`
  );
}

/**
 * Drive the design-system {@link Select} (a Radix `Select` skin) from the bridge.
 *
 * The visible testid sits on the button trigger, so a native `.value` set is not
 * available. Instead reproduce a real interaction: open the listbox via the
 * realistic pointer sequence, then click the option whose `data-value` matches.
 * Radix portals its content, so options are searched in both the bridge root and
 * the owning document (where the portal lands under `<body>`).
 */
async function selectRadixOption(
  root: ParentNode,
  trigger: Element,
  testId: string,
  value: string,
  budgetMs: number
): Promise<string | null> {
  const doc = ownerDocument(root);
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(value)
      : value.replace(/["\\]/g, "\\$&");
  // Scope to `.ui-select__item` so the trigger's own `data-value` mirror never
  // matches — only the mounted listbox options do.
  const optionSelector = `.ui-select__item[data-value="${escaped}"]`;

  const findOption = (): Element | null =>
    root.querySelector(optionSelector) ?? doc.querySelector(optionSelector);

  const { found: option, attempts } = await openRadixListboxUntil(
    root,
    testId,
    trigger,
    findOption,
    budgetMs
  );
  if (!option) {
    const seen = describeMissingOption(root, trigger, testId, attempts);
    // Close the listbox again, as a user who did not find the option presses
    // Escape. Left open, Radix keeps the page under it inert (`pointer-events:
    // none` on <body>), so every later click reads as covered by <html> (#6256).
    await closeListboxOf(trigger, doc, budgetMs);
    return `option "${value}" not found in the open Radix listbox (${seen})`;
  }
  const optAnchor = centerOf(option);
  clickSequence(option, optAnchor.x, optAnchor.y);
  return null;
}

/** How long a select verb waits for a listbox to open or close (unit tests shorten it). */
function selectBudgetMs(deps: BridgeDeps): number {
  return deps.actionTimeoutMs ?? ACTION_TIMEOUT_MS;
}

/** How many open menus `closeMenus` closes one Escape at a time before giving up. */
const MAX_MENU_CLOSE_ROUNDS = 8;

/** Named DOM keys whose `code` / legacy `keyCode` aren't derivable from the char. */
const NAMED_KEYS: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  " ": { code: "Space", keyCode: 32 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
};

/** The `KeyboardEvent.code` for a DOM key value (e.g. `"s"` → `"KeyS"`). */
function domCodeFor(key: string): string | undefined {
  if (NAMED_KEYS[key]) return NAMED_KEYS[key].code;
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return undefined;
}

/** The legacy numeric `keyCode` for a DOM key value, or 0 when unknown. */
function legacyKeyCodeFor(key: string): number {
  if (NAMED_KEYS[key]) return NAMED_KEYS[key].keyCode;
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
  return 0;
}

/**
 * Build a `KeyboardEvent` with a working legacy `keyCode`.
 *
 * The `keyCode` property is read-only and absent from `KeyboardEventInit`, but
 * Monaco's `StandardKeyboardEvent` still reads `e.keyCode` (the deprecated
 * numeric) to resolve keybindings — a synthetic event leaves it `0`, so
 * `Ctrl+S` / `Ctrl+End` would resolve to `Unknown` and do nothing. Defining the
 * property after construction is the portable way to give the event a real
 * `keyCode` so keybinding-driven editors respond as they do to real input.
 */
function keyboardEvent(type: string, init: KeyboardEventInit, key: string): KeyboardEvent {
  const event = new KeyboardEvent(type, init);
  const keyCode = legacyKeyCodeFor(key);
  if (keyCode) {
    Object.defineProperty(event, "keyCode", { get: () => keyCode });
    Object.defineProperty(event, "which", { get: () => keyCode });
  }
  return event;
}

/**
 * Upper bound (ms) on how long {@link nextFrame} waits for its two rAF ticks
 * before a wall-clock timer resolves it instead. See {@link nextFrame}.
 */
const FRAME_YIELD_FALLBACK_MS = 100;

/**
 * Yield to the event loop so React can flush a render + effects between
 * synthetic pointer events. @dnd-kit's `DndContext` measures droppable rects in
 * a post-activation render/effect cycle; without a yield, every pointer event
 * fires in one task and collision detection never sees those rects (so a drag
 * ends with `over: null` and reorders nothing). Two frames clears the commit and
 * its follow-up effects.
 *
 * Never resolves purely on `requestAnimationFrame`: a real WebView *has* rAF but
 * **throttles or fully pauses it when its window is occluded or backgrounded**
 * (a macOS WKWebView compositor behavior, aggravated by concurrent build load).
 * A frame-poll that awaits rAF alone then stalls with no frames delivered, so
 * the `select`/`dragTo` verbs that call this hang until the bridge's 10s command
 * timeout fires — the #2460 symptom. So race the two rAF ticks against a
 * wall-clock fallback: under a healthy rAF the double-tick (~32 ms) wins and
 * dnd-kit still gets its two real frames; under a throttled/paused rAF the timer
 * wins and the caller advances instead of hanging. Also covers environments with
 * no rAF at all (falls back to the timer alone).
 */
function nextFrame(): Promise<void> {
  const viaTimer = new Promise<void>((resolve) =>
    clock.setTimeout(resolve, FRAME_YIELD_FALLBACK_MS)
  );
  if (typeof requestAnimationFrame !== "function") return viaTimer;
  const viaFrames = new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );
  return Promise.race([viaFrames, viaTimer]);
}

/**
 * @dnd-kit's `PointerSensor.detach()` removes its document-level listeners on a
 * `setTimeout(removeAll, 50)` (see `AbstractPointerSensor.detach` in
 * `@dnd-kit/core`). One of those is a **capture-phase `click` listener installed
 * on drag activation that `stopPropagation`s every click** — so a `click` verb
 * fired within ~50 ms of a drag's `pointerup` is swallowed and its handler never
 * runs (the drop's own effect has landed, but the *following* click is eaten).
 * `dragTo` therefore waits past that teardown window before resolving, so any
 * verb issued after a drag (e.g. clicking the tab-group chip a just-moved tab was
 * dropped onto, #2609) sees a settled DOM. 80 ms clears the 50 ms timer plus
 * scheduling jitter.
 */
const DRAG_END_SETTLE_MS = 80;
function settleAfterDrag(): Promise<void> {
  return new Promise<void>((resolve) => clock.setTimeout(resolve, DRAG_END_SETTLE_MS));
}

/** Walk a dot-path into a plain object, returning a sentinel when unresolvable. */
const MISSING = Symbol("missing");
function resolvePath(state: Record<string, unknown>, path: string): unknown {
  let current: unknown = state;
  for (const key of path.split(".")) {
    if (current == null || typeof current !== "object") return MISSING;
    if (!(key in (current as Record<string, unknown>))) return MISSING;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Characters per `readCoverage` chunk (#3657). JSON-escaping inside the response
 * envelope can grow a chunk, so this stays well under the runner's 32 MiB frame
 * limit (`MAX_BRIDGE_FRAME_BYTES` in the Python harness).
 */
export const COVERAGE_CHUNK_CHARS = 4 * 1024 * 1024;

/** The serialized coverage snapshot the current chunked read pages through. */
let coverageSnapshot: string | undefined;

/**
 * One chunk of the serialized coverage object, or `null` when there is none (an
 * uninstrumented build). Offset 0 serializes a fresh snapshot; any other offset
 * pages through the snapshot taken at offset 0, so every chunk of one read comes
 * from the same moment even while the app keeps running.
 */
export function readCoverageChunk(
  coverage: unknown,
  offset: number,
  chunkChars: number = COVERAGE_CHUNK_CHARS
): CoverageChunk | null {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`offset must be a non-negative integer, got ${String(offset)}`);
  }
  if (offset === 0) {
    coverageSnapshot =
      coverage !== null && typeof coverage === "object" ? JSON.stringify(coverage) : undefined;
  }
  if (coverageSnapshot === undefined) {
    if (offset !== 0) throw new Error("no coverage snapshot to continue; read offset 0 first");
    return null;
  }
  if (offset > coverageSnapshot.length) {
    throw new Error(`offset ${offset} is past the snapshot's ${coverageSnapshot.length} chars`);
  }
  return {
    total: coverageSnapshot.length,
    offset,
    chunk: coverageSnapshot.slice(offset, offset + chunkChars),
  };
}

/** Error returned by every `projection*` verb when the recorder is not wired. */
const PROJECTION_UNAVAILABLE =
  "projection recorder is not available (test bridge not in projection mode)";

/** A DOMRect as a plain box (CSS pixels). */
function boxOf(el: Element): MeasuredBox {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/** Whether `el` is rendered: a non-empty box and not hidden by style. */
function isRendered(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const style = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

/** Whether `el` holds a non-blank text node of its own. */
function hasOwnText(el: Element): boolean {
  return Array.from(el.childNodes).some(
    (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== ""
  );
}

/** The `measureElement` result for `el` (#5535). */
function measureElement(el: Element, descendants?: "buttons" | "text"): MeasuredElement {
  const result: MeasuredElement = {
    rect: boxOf(el),
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    title: el.getAttribute("title"),
    text: (el.textContent ?? "").trim(),
  };
  if (descendants) {
    const nodes =
      descendants === "buttons"
        ? Array.from(el.querySelectorAll('button, [role="button"]'))
        : Array.from(el.querySelectorAll("*")).filter(hasOwnText);
    result.items = nodes.map((node) => {
      const style = (node.ownerDocument.defaultView ?? window).getComputedStyle(node);
      return {
        testId: node.getAttribute("data-testid"),
        label: node.getAttribute("aria-label"),
        text: (node.textContent ?? "").trim(),
        rect: boxOf(node),
        visible: isRendered(node),
        overflows: node.scrollWidth > node.clientWidth,
        // "ellipsis" tells an ellipsized name from a hard cut (#5623).
        textOverflow: style.textOverflow || "clip",
        // A filled primary from a ghost button, read on the button itself:
        // a toast action's testId sits on its inner label (#6691).
        background: style.backgroundColor,
      };
    });
  }
  return result;
}

const ok = (action: BridgeCommand["action"], value?: unknown): BridgeResponse =>
  value === undefined ? { ok: true, action } : { ok: true, action, value };

const fail = (action: BridgeCommand["action"], error: string): BridgeResponse => ({
  ok: false,
  action,
  error,
});

/**
 * The `compose` verb (#3059): replay an IME composition on the `testId` control,
 * or on the input textarea of the terminal in `tabId` (the active tab).
 */
async function compose(command: ComposeCommand, deps: BridgeDeps): Promise<BridgeResponse> {
  if (!Array.isArray(command.updates) || typeof command.commit !== "string") {
    return fail("compose", "compose needs `updates` (string[]) and `commit` (string)");
  }
  let target: Element | undefined;
  if (command.testId) {
    target = findByTestId(deps.root, command.testId) ?? undefined;
    if (!target) return fail("compose", `no element with data-testid="${command.testId}"`);
  } else {
    if (!deps.getTerminalInputElement) {
      return fail("compose", "terminal composition is not available");
    }
    const tabId = command.tabId ?? deps.getActiveTabId();
    if (!tabId) return fail("compose", "no active terminal to compose into");
    target = deps.getTerminalInputElement(tabId);
    if (!target) return fail("compose", `no terminal registered for tab "${tabId}"`);
  }
  if (!isComposableControl(target)) {
    return fail("compose", "the composition target is not an input or textarea");
  }
  try {
    await replayComposition(target, command.updates, command.commit);
    return ok("compose");
  } catch (error) {
    return fail("compose", errorMessage(error));
  }
}

/**
 * The `terminalKey` verb (#5966): press `key` on the hidden input textarea of
 * the terminal in `tabId` (the active tab), where xterm listens for keys.
 *
 * Mirrors the browser's sequence for a real keystroke: focus, `keydown`, then
 * `keypress` only when the keydown was not cancelled and the key produces a
 * character (one printable character, or Enter), then `keyup`. xterm cancels
 * the keydowns it handles itself (Enter → `\r`) and the ones the app's custom
 * key handler swallows, so those get no keypress, as with a real key.
 */
function terminalKey(command: TerminalKeyCommand, deps: BridgeDeps): BridgeResponse {
  if (typeof command.key !== "string" || command.key === "") {
    return fail("terminalKey", "terminalKey needs a `key`");
  }
  if (!deps.getTerminalInputElement) {
    return fail("terminalKey", "terminal key input is not available");
  }
  const tabId = command.tabId ?? deps.getActiveTabId();
  if (!tabId) return fail("terminalKey", "no active terminal to press a key in");
  const target = deps.getTerminalInputElement(tabId);
  if (!target) return fail("terminalKey", `no terminal registered for tab "${tabId}"`);
  // As in `pressKey`: `.focus()` no-ops on an occluded webview, so also fire
  // the `focus` event a real focus default action fires.
  target.focus();
  target.dispatchEvent(new FocusEvent("focus"));
  const init: KeyboardEventInit = {
    key: command.key,
    code: domCodeFor(command.key),
    ctrlKey: command.ctrl ?? false,
    metaKey: command.meta ?? false,
    shiftKey: command.shift ?? false,
    altKey: command.alt ?? false,
    bubbles: true,
    cancelable: true,
  };
  const down = keyboardEvent("keydown", init, command.key);
  target.dispatchEvent(down);
  const producesChar = command.key.length === 1 || command.key === "Enter";
  if (!down.defaultPrevented && producesChar && !init.ctrlKey && !init.metaKey) {
    const charCode = command.key === "Enter" ? 13 : command.key.charCodeAt(0);
    const press = new KeyboardEvent("keypress", init);
    Object.defineProperty(press, "charCode", { get: () => charCode });
    Object.defineProperty(press, "keyCode", { get: () => charCode });
    Object.defineProperty(press, "which", { get: () => charCode });
    target.dispatchEvent(press);
  }
  target.dispatchEvent(keyboardEvent("keyup", init, command.key));
  return ok("terminalKey");
}

/**
 * Execute a single {@link BridgeCommand} against the live app and return a
 * structured {@link BridgeResponse}.
 *
 * The function never throws: every failure path produces an `ok: false` response
 * with an agent-readable `error`, so a test runner can branch on the result
 * rather than catch exceptions. It is async because `terminalInput` awaits the
 * session send path; the other commands resolve immediately.
 */
export async function dispatchCommand(
  command: BridgeCommand,
  deps: BridgeDeps
): Promise<BridgeResponse> {
  switch (command.action) {
    case "exists": {
      return ok("exists", findByTestId(deps.root, command.testId) !== null);
    }

    case "getText": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("getText", `no element with data-testid="${command.testId}"`);
      return ok("getText", el.textContent ?? "");
    }

    case "getAttribute": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("getAttribute", `no element with data-testid="${command.testId}"`);
      return ok("getAttribute", el.getAttribute(command.attribute));
    }

    case "getValue": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("getValue", `no element with data-testid="${command.testId}"`);
      // Radix `Select` primitive: the value lives in the trigger's `data-value`
      // (there is no native `.value`), mirrored by the `Select` component.
      if (el.classList.contains("ui-select__trigger")) {
        return ok("getValue", el.getAttribute("data-value") ?? "");
      }
      if (
        !(el instanceof HTMLInputElement) &&
        !(el instanceof HTMLTextAreaElement) &&
        !(el instanceof HTMLSelectElement)
      ) {
        return fail(
          "getValue",
          `element data-testid="${command.testId}" has no value (not an input/textarea/select)`
        );
      }
      return ok("getValue", el.value);
    }

    case "getFocused": {
      const active = ownerDocument(deps.root).activeElement;
      return ok("getFocused", {
        testId: active?.getAttribute("data-testid") ?? null,
        tag: active ? active.tagName.toLowerCase() : null,
      });
    }

    case "getComputedStyle": {
      const doc = ownerDocument(deps.root);
      let el: Element | null;
      if (command.testId == null) {
        el = doc.documentElement;
      } else {
        el = findByTestId(deps.root, command.testId);
        if (!el) {
          return fail("getComputedStyle", `no element with data-testid="${command.testId}"`);
        }
      }
      const view = doc.defaultView ?? window;
      const value = view.getComputedStyle(el).getPropertyValue(command.property).trim();
      return ok("getComputedStyle", value);
    }

    case "measureElement": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("measureElement", `no element with data-testid="${command.testId}"`);
      return ok("measureElement", measureElement(el, command.descendants));
    }

    case "scrollIntoView": {
      // Waits for the element to mount, like the click that usually follows
      // (#6353): a harness that saw a new row in a store region can ask before
      // React has rendered it.
      const el = await mountedTarget(deps, command.testId);
      if (!el) return fail("scrollIntoView", `no element with data-testid="${command.testId}"`);
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      return ok("scrollIntoView");
    }

    case "renderSettled": {
      try {
        return ok("renderSettled", await renderSettled(deps.root, command));
      } catch (error) {
        return fail("renderSettled", errorMessage(error));
      }
    }

    case "sampleCanvas": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("sampleCanvas", `no element with data-testid="${command.testId}"`);
      if (el.tagName.toLowerCase() !== "canvas") {
        return fail("sampleCanvas", `element data-testid="${command.testId}" is not a <canvas>`);
      }
      const canvas = el as HTMLCanvasElement;
      const { width, height } = canvas;
      const points = command.points ?? [];
      const bad = points.find(
        (p) =>
          !Number.isInteger(p?.x) ||
          !Number.isInteger(p?.y) ||
          p.x < 0 ||
          p.y < 0 ||
          p.x >= width ||
          p.y >= height
      );
      if (bad) {
        return fail(
          "sampleCanvas",
          `point ${JSON.stringify(bad)} is not an integer inside the ${width}x${height} canvas`
        );
      }
      if (points.length === 0) return ok("sampleCanvas", { width, height, pixels: [] });
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext("2d");
      } catch (error) {
        return fail("sampleCanvas", errorMessage(error));
      }
      if (!ctx)
        return fail("sampleCanvas", `canvas data-testid="${command.testId}" has no 2D context`);
      try {
        const pixels = points.map((p) => {
          const d = ctx.getImageData(p.x, p.y, 1, 1).data;
          return [d[0], d[1], d[2], d[3]] as [number, number, number, number];
        });
        return ok("sampleCanvas", { width, height, pixels });
      } catch (error) {
        return fail("sampleCanvas", errorMessage(error));
      }
    }

    case "click": {
      const target = await actionableTarget(deps, command.testId, command.force);
      if ("error" in target) return fail("click", target.error);
      const { el } = target;
      const { x, y } = centerOf(el);
      try {
        clickSequence(el, x, y);
      } finally {
        if (target.hovered) clearForcedHover(el.ownerDocument);
      }
      return ok("click");
    }

    case "doubleClick": {
      const target = await actionableTarget(deps, command.testId, command.force);
      if ("error" in target) return fail("doubleClick", target.error);
      const { el } = target;
      const { x, y } = centerOf(el);
      // A real double-click fires two full click rounds, then a `dblclick` — the
      // event React's `onDoubleClick` listens for (e.g. sidebar connect, which is
      // the only path that raises the SSH key-passphrase prompt).
      try {
        clickSequence(el, x, y);
        clickSequence(el, x, y);
        dispatchMouse(el, "dblclick", x, y);
      } finally {
        if (target.hovered) clearForcedHover(el.ownerDocument);
      }
      return ok("doubleClick");
    }

    case "resizeWindow": {
      try {
        await deps.resizeWindow(command.width, command.height);
        return ok("resizeWindow");
      } catch (error) {
        return fail("resizeWindow", errorMessage(error));
      }
    }

    case "drag": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("drag", `no element with data-testid="${command.testId}"`);
      const { x: startX, y: startY } = centerOf(el);
      const endX = startX + command.dx;
      const endY = startY + (command.dy ?? 0);
      // Press on the handle, then move/release on the document — drag handlers
      // attach their move/up listeners there and read clientX. Each step fires the
      // pointer event then its compatibility mouse event, as a real browser does:
      // mouse-based handlers (useSidebarResize) see mousedown/move/up, while
      // react-resizable-panels' split separators (#3693) listen for pointer events
      // on the document and need `buttons: 1` on the move to stay in drag mode.
      const doc = ownerDocument(deps.root);
      dispatchPointer(el, "pointerdown", startX, startY, 1);
      dispatchMouse(el, "mousedown", startX, startY);
      dispatchPointer(doc, "pointermove", endX, endY, 1);
      dispatchMouse(doc, "mousemove", endX, endY);
      dispatchPointer(doc, "pointerup", endX, endY, 0);
      dispatchMouse(doc, "mouseup", endX, endY);
      return ok("drag");
    }

    case "dragTo": {
      const from = findByTestId(deps.root, command.fromTestId);
      if (!from) return fail("dragTo", `no element with data-testid="${command.fromTestId}"`);
      let start = centerOf(from);
      const doc = ownerDocument(deps.root);
      // A nudge that comfortably clears the tab PointerSensor's activation
      // distance (`distance: 5` in SplitView.tsx) without reaching the target.
      const WAKE_DISTANCE = 12;
      // Intermediate moves toward the target; one frame is yielded after each so
      // dnd-kit re-measures and recomputes `over` as the pointer advances.
      const STEPS = 6;
      // Move toward (x, y) and yield a frame. @dnd-kit's PointerSensor only
      // *activates* once a move crosses its activation distance, and DndContext
      // then measures droppable rects in a React render/effect cycle from which
      // the drop target (`over`) is computed. Firing every event in one
      // synchronous task gives that cycle no chance to run, so collision
      // detection sees no rects, `over` stays null, and the drop reorders
      // nothing — hence the yield after every move. See docs/testing/test-bridge.md.
      const mods = command.modifiers;
      const moveTo = async (x: number, y: number): Promise<void> => {
        dispatchPointer(doc, "pointermove", x, y, undefined, mods);
        await nextFrame();
      };
      // Release over the target. When asked to `observe`, first let the last
      // move's render land, then snapshot the mid-drag UI the release removes.
      const release = async (target: Element, x: number, y: number): Promise<BridgeResponse> => {
        const settled = await settleDropOver(deps.root, command.toTestId, target);
        if (settled && (!settled.over || settled.frames > 0)) {
          frontendDurableInfo(
            DRAG_LOG_TARGET,
            settled.over
              ? `dragTo ${command.toTestId}: drop target reported over after ` +
                  `${settled.frames} frame(s)`
              : `dragTo ${command.toTestId}: drop target never reported over after ` +
                  `${settled.frames} frame(s); releasing anyway`
          );
        }
        let observed: DragObservations | undefined;
        if (command.observe) {
          await nextFrame();
          observed = observeElements(deps.root, command.observe);
        }
        dispatchPointer(doc, "pointerup", x, y, undefined, mods);
        await settleAfterDrag();
        return ok("dragTo", observed);
      };

      // Some drop targets — the `PanelDropZone` edge/center overlays (#2583) —
      // mount only *while a drag is active*, so they cannot be resolved before
      // `pointerdown`. Resolve the target up-front when it already exists (tab
      // reorder, sidebar drops); otherwise press first, wake the sensor so the
      // drag-only zones mount, then resolve the now-present target.
      let to = findByTestId(deps.root, command.toTestId);
      // A target laid out exactly on top of the source (#4110) gives the drag no
      // direction. Give the layout a bounded number of frames to separate them —
      // then log the geometry durably either way, so a failure artifact shows
      // where the bridge pressed and where it aimed.
      // A drag onto *itself* (a folder dropped on its own row — the refused
      // self-drop) is deliberate: there is nothing to wait for.
      let overlapFrames = 0;
      while (
        to &&
        to !== from &&
        centersCoincide(from, to) &&
        overlapFrames < DRAG_OVERLAP_SETTLE_FRAMES
      ) {
        await nextFrame();
        overlapFrames++;
        to = findByTestId(deps.root, command.toTestId);
      }
      if (to && overlapFrames > 0) {
        start = centerOf(from);
      }
      if (to) {
        const overlap = centersCoincide(from, to);
        const source = from;
        const target = to;
        frontendDurableInfo(
          DRAG_LOG_TARGET,
          `dragTo ${command.fromTestId} [${describeRect(source)}] -> ${command.toTestId} ` +
            `[${describeRect(target)}]` +
            (mods && Object.values(mods).some(Boolean) ? ` holding ${JSON.stringify(mods)}` : "") +
            (overlapFrames > 0
              ? overlap
                ? ` — target still on top of the source after ${overlapFrames} frame(s); ` +
                  `dragging anyway with a fixed-direction wake`
                : ` — target separated from the source after ${overlapFrames} frame(s)`
              : "")
        );
      }
      dispatchPointer(from, "pointerdown", start.x, start.y, undefined, mods);

      if (!to) {
        // Nudge past the activation distance in a fixed direction — the only
        // requirement is to cross it so the drop zones render; the real target
        // coordinates are read afterwards.
        let wakeX = start.x + WAKE_DISTANCE;
        await moveTo(wakeX, start.y);
        to = findByTestId(deps.root, command.toTestId);
        // The drag-only overlays mount only after the drag-start state change
        // flows through a React render/effect cycle, which can take more than the
        // single wake frame under load (CI, headless) — the race that failed the
        // whole layout-scrollback family as `no element panel-drop-…` on the
        // integration lane (#2668). Keep the drag active with a 1px jitter (a
        // zero-delta move is a no-op dnd-kit ignores) and poll across a bounded
        // number of frames until the now-mounted target resolves.
        const WAKE_POLL_FRAMES = 30;
        for (let attempt = 0; !to && attempt < WAKE_POLL_FRAMES; attempt++) {
          wakeX += attempt % 2 === 0 ? 1 : -1;
          await moveTo(wakeX, start.y);
          to = findByTestId(deps.root, command.toTestId);
        }
        if (!to) {
          // Release so no drag is left dangling, then report the miss.
          dispatchPointer(doc, "pointerup", wakeX, start.y, undefined, mods);
          return fail("dragTo", `no element with data-testid="${command.toTestId}"`);
        }
        const end = centerOf(to);
        frontendDurableInfo(
          DRAG_LOG_TARGET,
          `dragTo ${command.fromTestId} [${describeRect(from)}] -> ${command.toTestId} ` +
            `[${describeRect(to)}] (mounted after the drag started)`
        );
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        for (let i = 1; i <= STEPS; i++) {
          await moveTo(start.x + (dx * i) / STEPS, start.y + (dy * i) / STEPS);
        }
        return release(to, end.x, end.y);
      }

      // Target already present: wake toward it, step to it, then release once the
      // final position over the target has settled.
      const target = to;
      const end = centerOf(target);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const dist = Math.hypot(dx, dy);
      // The wake must always clear the activation distance. Toward the target
      // when it is far enough away; otherwise (a target on top of the source,
      // #4110) in a fixed direction — a wake of `dx / 1 * 12` with dx = 0 never
      // moved the pointer at all, so dnd-kit stayed pending and the release
      // aborted the press with no drag, no drop and no error.
      if (dist >= WAKE_DISTANCE) {
        await moveTo(start.x + (dx / dist) * WAKE_DISTANCE, start.y + (dy / dist) * WAKE_DISTANCE);
      } else {
        await moveTo(start.x + WAKE_DISTANCE, start.y);
      }
      for (let i = 1; i <= STEPS; i++) {
        await moveTo(start.x + (dx * i) / STEPS, start.y + (dy * i) / STEPS);
      }
      return release(target, end.x, end.y);
    }

    case "type": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("type", `no element with data-testid="${command.testId}"`);
      const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (!field && !isContentEditable(el)) {
        return fail(
          "type",
          `element data-testid="${command.testId}" is not editable ` +
            `(not an input, textarea or contenteditable)`
        );
      }
      // A user types into a field that holds the focus (#6149): refuse one that
      // cannot take it, and give it the focus first, as a click into it would.
      const refuse = (why: string) =>
        fail("type", `element data-testid="${command.testId}" cannot be typed into: ${why}`);
      if (el.matches(":disabled")) return refuse("it is disabled");
      if (field && el.readOnly) return refuse("it is read-only");
      if (el.closest("[inert]")) return refuse("it is inside an inert region");
      (el as HTMLElement).focus();
      if (el.ownerDocument.activeElement !== el) return refuse("it does not take the focus");
      if (!field) {
        el.textContent = command.text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return ok("type");
      }
      // Drive React's controlled inputs via the native value setter, then fire an
      // input event — the same approach the E2E helpers use to remain robust
      // against WebKitGTK keyboard-state corruption after terminal sessions.
      const prototype =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      setter?.call(el, command.text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return ok("type");
    }

    case "contextMenu": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("contextMenu", `no element with data-testid="${command.testId}"`);
      // Aim the event at the element's center so menu libraries that position at
      // the pointer (Radix `ContextMenu`) anchor sensibly. `getBoundingClientRect`
      // is absent in some jsdom paths, so fall back to the origin.
      const rect = (el as HTMLElement).getBoundingClientRect?.();
      const clientX = rect ? Math.round(rect.left + rect.width / 2) : 0;
      const clientY = rect ? Math.round(rect.top + rect.height / 2) : 0;
      el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX,
          clientY,
        })
      );
      return ok("contextMenu");
    }

    case "pressKey": {
      let target: EventTarget | null;
      if (command.testId) {
        target = findByTestId(deps.root, command.testId);
        if (!target) return fail("pressKey", `no element with data-testid="${command.testId}"`);
        // A real keystroke always lands on the *focused* element: the browser
        // focuses an element as the default action of a user mousedown, which the
        // synthetic pointer sequence behind `click` does NOT reproduce. Focus the
        // target here so keybinding-driven editors (Monaco) see `textInputFocus`
        // and resolve cursor navigation (arrows) and the Save chord (Ctrl/Cmd+S)
        // — otherwise those keydowns fire but no-op (#2681). `.focus()` is a
        // no-op for non-focusable targets, so document-level handlers (e.g. an
        // Escape dismiss) keep working via event bubbling.
        //
        // `.focus()` alone is not enough on an occluded CI webview: it only
        // takes effect when the webview's document is the key/active window, so
        // it silently no-ops and Monaco's cursor keys (gated on `textInputFocus`)
        // never resolve — while the Save chord still works (its keybinding needs
        // only `editorId`, not focus). So also dispatch the `focus` event a real
        // focus default action fires. In Monaco's classic textarea input,
        // `TextAreaInput` flips `textInputFocus` straight from that DOM event,
        // regardless of whether OS-level focus stuck. The editor is forced into
        // textarea mode under the bridge for exactly this reason (see
        // `FileEditor` / `testInputEditorOptions`, #2694) — the EditContext input
        // ignores a synthetic focus (its `FocusTracker` re-reads the real
        // `activeElement`). Idempotent when focus already landed. (#2689, #2694)
        if (target instanceof HTMLElement) {
          target.focus();
          target.dispatchEvent(new FocusEvent("focus"));
        }
      } else {
        // No explicit target: aim at the focused element so a bare Escape/Enter
        // reaches document-level handlers (e.g. Radix's dismiss layer) by bubbling.
        const doc = deps.root instanceof Document ? deps.root : (deps.root.ownerDocument ?? null);
        target = doc?.activeElement ?? doc ?? null;
      }
      if (!target) return fail("pressKey", "no focused element to press a key on");
      const keyDoc = target instanceof Node ? (target.ownerDocument ?? null) : null;
      const focusedAtKeydown = keyDoc?.activeElement ?? null;
      const init: KeyboardEventInit = {
        key: command.key,
        code: domCodeFor(command.key),
        ctrlKey: command.ctrl ?? false,
        metaKey: command.meta ?? false,
        shiftKey: command.shift ?? false,
        altKey: command.alt ?? false,
        bubbles: true,
        cancelable: true,
      };
      target.dispatchEvent(keyboardEvent("keydown", init, command.key));
      // A real keyup reaches the element focused after the keydown. When the
      // keydown moved focus away (F6 region keys, #8780), send the keyup there:
      // xterm refocuses itself on any keyup it gets, so a keyup sent back to the
      // terminal would pull focus straight back in.
      const focusedAtKeyup = keyDoc?.activeElement ?? null;
      const movedFocus =
        target === focusedAtKeydown && focusedAtKeyup !== null && focusedAtKeyup !== target;
      const keyupTarget = movedFocus ? focusedAtKeyup : target;
      keyupTarget.dispatchEvent(keyboardEvent("keyup", init, command.key));
      return ok("pressKey");
    }

    case "terminalKey":
      return terminalKey(command, deps);

    case "editorCursor": {
      // Move the active editor's caret through Monaco's command API rather than a
      // synthetic arrow keydown: an occluded CI webview cannot flip Monaco's
      // `textInputFocus` gate, so a keydown fires but the caret never moves (the
      // deterministic #2694 failure). `editorActions.moveCursor` invokes the core
      // cursor command directly (no focus precondition) and still fires
      // `onDidChangeCursorPosition` → `editorStatus`. Absent unless a FileEditor
      // is mounted and visible, so a missing action means "no active editor".
      const actions = deps.getState().editorActions as
        | { moveCursor?: (direction: string, times?: number) => void }
        | null
        | undefined;
      if (!actions || typeof actions.moveCursor !== "function") {
        return fail("editorCursor", "no active editor to move the cursor in");
      }
      actions.moveCursor(command.direction, command.times ?? 1);
      return ok("editorCursor");
    }

    case "select": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("select", `no element with data-testid="${command.testId}"`);

      // The shared editable combobox (the detected-target picker, #9505).
      if (isComboboxInput(el)) {
        const err = await pickComboboxOption(
          el,
          command.testId,
          command.value,
          selectBudgetMs(deps)
        );
        return err ? fail("select", err) : ok("select");
      }

      // Radix `Select` primitive (the `ui/` design-system control): its testid
      // lands on the button trigger, not a native <select>. Drive it like a real
      // user — open the listbox, then click the option whose `data-value` matches.
      if (el.classList.contains("ui-select__trigger")) {
        const err = await selectRadixOption(
          deps.root,
          el,
          command.testId,
          command.value,
          selectBudgetMs(deps)
        );
        return err ? fail("select", err) : ok("select");
      }

      if (!(el instanceof HTMLSelectElement)) {
        return fail("select", `element data-testid="${command.testId}" is not a select`);
      }
      const options = Array.from(el.options).map((option) => option.value);
      if (!options.includes(command.value)) {
        return fail(
          "select",
          `option "${command.value}" not found in data-testid="${command.testId}" ` +
            `(have: ${options.join(", ")})`
        );
      }
      // Mirror the `type` workaround: drive the native value setter, then fire a
      // `change` event so React's controlled <select> onChange observes it.
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(el, command.value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return ok("select");
    }

    case "selectOptions": {
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("selectOptions", `no element with data-testid="${command.testId}"`);
      if (isComboboxInput(el)) {
        return ok(
          "selectOptions",
          await comboboxOptionValues(el, command.testId, selectBudgetMs(deps))
        );
      }
      if (el instanceof HTMLSelectElement) {
        return ok(
          "selectOptions",
          Array.from(el.options).map((option) => option.value)
        );
      }
      if (!el.classList.contains("ui-select__trigger")) {
        return fail("selectOptions", `element data-testid="${command.testId}" is not a select`);
      }
      const values = await radixOptionValues(deps.root, el, command.testId, selectBudgetMs(deps));
      return typeof values === "string"
        ? fail("selectOptions", `the listbox of data-testid="${command.testId}" ${values}`)
        : ok("selectOptions", values);
    }

    case "closeMenus": {
      const doc = ownerDocument(deps.root);
      const closed: string[] = [];
      // One Escape closes the top-most layer only (a submenu before its menu),
      // so close from the newest and look again, a bounded number of times.
      for (let round = 0; round < MAX_MENU_CLOSE_ROUNDS; round++) {
        const menus = openMenus(doc);
        const top = menus[menus.length - 1];
        if (!top) break;
        closed.push(describeElement(top));
        top.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            bubbles: true,
            cancelable: true,
          })
        );
        await nextFrame();
      }
      if (doc.body && doc.body.style.pointerEvents === "none") {
        closed.push("body pointer-events: none");
      }
      return ok("closeMenus", closed);
    }

    case "terminalInput": {
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("terminalInput", "no active terminal to write to");
      // Append a newline so the command runs, matching interactive Enter — the
      // backend's send_input choke point normalizes it to the session's
      // configured line ending (same path as `initialCommand + "\n"`).
      const sent = await deps.sendTerminalInput(tabId, command.text + "\n");
      return sent
        ? ok("terminalInput")
        : fail("terminalInput", `no terminal session registered for tab "${tabId}"`);
    }

    case "readTerminal": {
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("readTerminal", "no active terminal to read");
      const content = deps.readTerminal(tabId, command.joinFullWidthRows ?? false);
      if (content === undefined) {
        return fail("readTerminal", `no terminal registered for tab "${tabId}"`);
      }
      return ok("readTerminal", content);
    }

    case "scrollTerminal": {
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("scrollTerminal", "no active terminal to scroll");
      const scrolled = deps.scrollTerminal(tabId, command.lines ?? 0, command.toBottom ?? false);
      return scrolled
        ? ok("scrollTerminal")
        : fail("scrollTerminal", `no terminal registered for tab "${tabId}"`);
    }

    case "getTerminalViewport": {
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("getTerminalViewport", "no active terminal to read");
      const viewport = deps.getTerminalViewport(tabId);
      if (viewport === undefined) {
        return fail("getTerminalViewport", `no terminal registered for tab "${tabId}"`);
      }
      return ok("getTerminalViewport", viewport);
    }

    case "inspectTerminal": {
      if (!deps.inspectTerminal) {
        return fail("inspectTerminal", "terminal inspection is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("inspectTerminal", "no active terminal to inspect");
      const inspection = deps.inspectTerminal(tabId);
      if (inspection === undefined) {
        return fail("inspectTerminal", `no terminal registered for tab "${tabId}"`);
      }
      return ok("inspectTerminal", inspection);
    }

    case "readTerminalCells": {
      if (!deps.readTerminalCells) {
        return fail("readTerminalCells", "terminal cell reads are not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("readTerminalCells", "no active terminal to read");
      // `??`: a remote client sends JSON `null` for an omitted filter.
      const rows = deps.readTerminalCells(tabId, command.contains ?? undefined);
      if (rows === undefined) {
        return fail("readTerminalCells", `no terminal registered for tab "${tabId}"`);
      }
      return ok("readTerminalCells", rows);
    }

    case "compose":
      return compose(command, deps);

    case "measureTerminal": {
      if (!deps.measureTerminal) {
        return fail("measureTerminal", "terminal measurement is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("measureTerminal", "no active terminal to measure");
      const measurement = deps.measureTerminal(tabId);
      if (measurement === undefined) {
        return fail("measureTerminal", `no terminal registered for tab "${tabId}"`);
      }
      return ok("measureTerminal", measurement);
    }

    case "pointTerminal": {
      if (!deps.pointTerminal) {
        return fail("pointTerminal", "terminal pointing is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("pointTerminal", "no active terminal to point at");
      const result = deps.pointTerminal(tabId, command);
      if (result === undefined) {
        return fail("pointTerminal", `no terminal registered for tab "${tabId}"`);
      }
      if ("error" in result) return fail("pointTerminal", result.error);
      return ok("pointTerminal", result);
    }

    case "loseTerminalWebglContext": {
      if (!deps.loseTerminalWebglContext) {
        return fail("loseTerminalWebglContext", "webgl context loss is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("loseTerminalWebglContext", "no active terminal");
      const lost = deps.loseTerminalWebglContext(tabId);
      if (lost === undefined) {
        return fail("loseTerminalWebglContext", `no terminal registered for tab "${tabId}"`);
      }
      return ok("loseTerminalWebglContext", lost);
    }

    case "readTerminalWebglFrame": {
      if (!deps.readTerminalWebglFrame) {
        return fail("readTerminalWebglFrame", "webgl readback is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("readTerminalWebglFrame", "no active terminal");
      const pending = deps.readTerminalWebglFrame(tabId, command.repaint ?? true);
      if (pending === undefined) {
        return fail("readTerminalWebglFrame", `no terminal registered for tab "${tabId}"`);
      }
      try {
        return ok("readTerminalWebglFrame", await pending);
      } catch (error) {
        return fail("readTerminalWebglFrame", errorMessage(error));
      }
    }

    case "readTerminalOutput": {
      if (!deps.readTerminalOutput) {
        return fail("readTerminalOutput", "terminal output tap is not available");
      }
      const tabId = command.tabId ?? deps.getActiveTabId();
      if (!tabId) return fail("readTerminalOutput", "no active terminal to read");
      const tap = deps.readTerminalOutput(tabId);
      if (tap === undefined) {
        return fail("readTerminalOutput", `no output recorded for tab "${tabId}"`);
      }
      return ok("readTerminalOutput", tap);
    }

    case "readFrontendLog": {
      if (!deps.readFrontendLog) {
        return fail("readFrontendLog", "frontend log history is not available");
      }
      const needle = command.contains;
      const entries = deps.readFrontendLog();
      return ok(
        "readFrontendLog",
        needle ? entries.filter((entry) => entry.message.includes(needle)) : entries
      );
    }

    case "getJsErrors": {
      if (!deps.readJsErrors) return fail("getJsErrors", "the JS error buffer is not available");
      // `== null` also accepts the explicit JSON `null` a Python client sends.
      const since = command.since == null ? undefined : command.since;
      if (since !== undefined && (!Number.isInteger(since) || since < 0)) {
        return fail("getJsErrors", `since must be a non-negative integer, got ${String(since)}`);
      }
      return ok("getJsErrors", deps.readJsErrors(since));
    }

    case "getState": {
      const state = deps.getState();
      // `== null` catches both an omitted path and an explicit JSON `null` — a
      // remote client (e.g. the Python harness) sends `null`, not `undefined`.
      if (command.path == null) return ok("getState", state);
      const resolved = resolvePath(state, command.path);
      if (resolved === MISSING) {
        return fail("getState", `state path "${command.path}" does not resolve`);
      }
      return ok("getState", resolved);
    }

    case "screenshot": {
      try {
        return ok("screenshot", await deps.screenshot());
      } catch (error) {
        return fail("screenshot", errorMessage(error));
      }
    }

    case "emitEvent": {
      // Reject an empty name here rather than at the bus: Tauri would fail with
      // an opaque plugin error, and a test author's typo deserves a direct one.
      if (!command.event) return fail("emitEvent", "event name is required");
      try {
        await deps.emitEvent(command.event, command.payload);
        return ok("emitEvent");
      } catch (error) {
        return fail("emitEvent", errorMessage(error));
      }
    }

    case "severAgentTransport": {
      if (!command.agentId) return fail("severAgentTransport", "agentId is required");
      if (!deps.severAgentTransport) {
        return fail("severAgentTransport", "agent transport sever is not available");
      }
      try {
        return ok("severAgentTransport", await deps.severAgentTransport(command.agentId));
      } catch (error) {
        return fail("severAgentTransport", errorMessage(error));
      }
    }

    case "readSerialInputLines": {
      if (!command.sessionId) return fail("readSerialInputLines", "sessionId is required");
      if (!deps.readSerialInputLines) {
        return fail("readSerialInputLines", "serial input line read is not available");
      }
      try {
        return ok("readSerialInputLines", await deps.readSerialInputLines(command.sessionId));
      } catch (error) {
        return fail("readSerialInputLines", errorMessage(error));
      }
    }

    case "closeWindow": {
      if (!deps.closeWindow) return fail("closeWindow", "window close is not available");
      try {
        await deps.closeWindow();
        return ok("closeWindow");
      } catch (error) {
        return fail("closeWindow", errorMessage(error));
      }
    }

    case "listWindows": {
      if (!deps.listWindows) return fail("listWindows", "window listing is not available");
      try {
        return ok("listWindows", await deps.listWindows());
      } catch (error) {
        return fail("listWindows", errorMessage(error));
      }
    }

    case "windowGeometry": {
      if (!deps.windowGeometry) return fail("windowGeometry", "window geometry is not available");
      try {
        return ok("windowGeometry", await deps.windowGeometry());
      } catch (error) {
        return fail("windowGeometry", errorMessage(error));
      }
    }

    case "moveWindow": {
      if (!deps.moveWindow) return fail("moveWindow", "window move is not available");
      if (!Number.isInteger(command.x) || !Number.isInteger(command.y)) {
        return fail("moveWindow", "x and y must be integer physical pixels");
      }
      try {
        await deps.moveWindow(command.x, command.y);
        return ok("moveWindow");
      } catch (error) {
        return fail("moveWindow", errorMessage(error));
      }
    }

    case "osInputProbe": {
      const doc = ownerDocument(deps.root);
      const view = doc.defaultView ?? window;
      let rect: OsInputProbeResult["rect"];
      let hits: OsInputProbeResult["hits"];
      if (command.testId != null) {
        const el = findByTestId(deps.root, command.testId);
        if (!el) return fail("osInputProbe", `no element with data-testid="${command.testId}"`);
        const r = (el as HTMLElement).getBoundingClientRect();
        rect = { left: r.left, top: r.top, width: r.width, height: r.height };
        if (command.points) hits = command.points.map(({ x, y }) => hitTest(doc, el, x, y));
      }
      const events = inputProbeEvents();
      armInputProbe(doc, command.reset === true);
      const result: OsInputProbeResult = {
        events: command.reset === true ? [] : events,
        devicePixelRatio: view.devicePixelRatio,
        innerWidth: view.innerWidth,
        innerHeight: view.innerHeight,
        hasFocus: doc.hasFocus(),
        ...(rect ? { rect } : {}),
        ...(hits ? { hits } : {}),
      };
      return ok("osInputProbe", result);
    }

    case "forceHover": {
      const doc = ownerDocument(deps.root);
      if (command.testId == null) {
        clearForcedHover(doc);
        return ok("forceHover", { rules: 0 } satisfies ForceHoverResult);
      }
      const el = findByTestId(deps.root, command.testId);
      if (!el) return fail("forceHover", `no element with data-testid="${command.testId}"`);
      return ok("forceHover", { rules: forceHover(el) } satisfies ForceHoverResult);
    }

    case "readCoverage": {
      try {
        const chunk = readCoverageChunk(deps.getCoverage?.(), command.offset ?? 0);
        return ok("readCoverage", chunk);
      } catch (error) {
        return fail("readCoverage", errorMessage(error));
      }
    }

    case "exitApp": {
      if (!deps.exitApp) return fail("exitApp", "app exit is not available");
      try {
        await deps.exitApp();
        return ok("exitApp");
      } catch (error) {
        return fail("exitApp", errorMessage(error));
      }
    }

    case "stubNativeDialog": {
      if (command.kind !== "open" && command.kind !== "save") {
        return fail("stubNativeDialog", 'kind must be "open" or "save"');
      }
      if (!deps.stubNativeDialog) {
        return fail("stubNativeDialog", "native dialog stubbing is not available");
      }
      try {
        await deps.stubNativeDialog(command.kind, command.path ?? null);
        return ok("stubNativeDialog");
      } catch (error) {
        return fail("stubNativeDialog", errorMessage(error));
      }
    }

    case "projectionSubscribe": {
      if (!deps.projection) return fail("projectionSubscribe", PROJECTION_UNAVAILABLE);
      try {
        return ok("projectionSubscribe", await deps.projection.subscribe(command.region));
      } catch (error) {
        return fail("projectionSubscribe", errorMessage(error));
      }
    }

    case "projectionDispatch": {
      if (!deps.projection) return fail("projectionDispatch", PROJECTION_UNAVAILABLE);
      try {
        const ack = await deps.projection.dispatch({
          kind: command.kind,
          payload: command.payload,
          intentId: command.intentId,
          clientId: command.clientId,
        });
        return ok("projectionDispatch", ack);
      } catch (error) {
        return fail("projectionDispatch", errorMessage(error));
      }
    }

    case "projectionState": {
      if (!deps.projection) return fail("projectionState", PROJECTION_UNAVAILABLE);
      try {
        return ok("projectionState", deps.projection.state(command.subscriptionId));
      } catch (error) {
        return fail("projectionState", errorMessage(error));
      }
    }

    case "projectionDropNext": {
      if (!deps.projection) return fail("projectionDropNext", PROJECTION_UNAVAILABLE);
      try {
        deps.projection.dropNext(command.subscriptionId, command.count);
        return ok("projectionDropNext");
      } catch (error) {
        return fail("projectionDropNext", errorMessage(error));
      }
    }

    case "projectionResync": {
      if (!deps.projection) return fail("projectionResync", PROJECTION_UNAVAILABLE);
      try {
        return ok("projectionResync", await deps.projection.resync(command.subscriptionId));
      } catch (error) {
        return fail("projectionResync", errorMessage(error));
      }
    }

    case "projectionUnsubscribe": {
      if (!deps.projection) return fail("projectionUnsubscribe", PROJECTION_UNAVAILABLE);
      try {
        deps.projection.unsubscribe(command.subscriptionId);
        return ok("projectionUnsubscribe");
      } catch (error) {
        return fail("projectionUnsubscribe", errorMessage(error));
      }
    }

    default: {
      const action = (command as { action?: unknown }).action;
      return {
        ok: false,
        action: String(action) as BridgeCommand["action"],
        error: `unknown command action "${String(action)}"`,
      };
    }
  }
}
