/**
 * In-app test bridge protocol.
 *
 * The test bridge exposes a small, transport-agnostic command vocabulary that an
 * external test runner (or AI coding agent) uses to drive and introspect the
 * running termiHub UI. Unlike WebDriver, the bridge runs *inside* the app, so it
 * works identically on every platform — including macOS, where no WKWebView
 * WebDriver exists (see ADR-5 in docs/architecture.md).
 *
 * Commands are resolved against the live DOM (by `data-testid`), the
 * {@link TerminalRegistry} (for reliable in-memory terminal buffer reads), and
 * the Zustand app store (for state introspection). Every command produces a
 * {@link BridgeResponse} whose shape is deliberately simple so an agent can read
 * the outcome without parsing prose.
 */

/** Click the element carrying the given `data-testid`. */
export interface ClickCommand {
  action: "click";
  testId: string;
  /**
   * Click even when a user could not (#6149): skip the wait and the refusal of
   * a disabled, aria-disabled, inert, sizeless or covered target. Only for a
   * test that clicks such a control on purpose, e.g. an invalid form's
   * aria-disabled Save, which shows every reason (#5917).
   */
  force?: boolean;
}

/**
 * Double-click the element carrying the given `data-testid`.
 *
 * Many "activate" gestures are only reachable via a real double-click and a
 * single {@link ClickCommand} never triggers them: connecting a saved connection
 * from the sidebar (`ConnectionList`'s `onDoubleClick` — the only path that
 * raises the SSH key-passphrase prompt), entering a directory in the file
 * browser, and opening a file in the editor. This dispatches the full sequence a
 * real double-click produces: two pointer→mouse→click rounds followed by a
 * `dblclick` event (which React's `onDoubleClick` listens for).
 */
export interface DoubleClickCommand {
  action: "doubleClick";
  testId: string;
  /** As {@link ClickCommand.force}. */
  force?: boolean;
}

/**
 * Set the value of an `<input>`/`<textarea>` carrying the given `data-testid`.
 *
 * Uses the native value setter + an `input` event so React's controlled inputs
 * observe the change — the same workaround the E2E helpers use to survive
 * WebKitGTK keyboard-state corruption after terminal sessions.
 */
export interface TypeCommand {
  action: "type";
  testId: string;
  text: string;
}

/**
 * Choose an option of a `<select>` carrying the given `data-testid`.
 *
 * A counterpart to {@link TypeCommand} for native dropdowns (connection type,
 * SSH auth method, theme, …): sets `value` via the native setter and dispatches a
 * `change` event so React's controlled `<select>` observes it. Fails if the
 * element is not a `<select>` or `value` is not one of its options.
 */
export interface SelectCommand {
  action: "select";
  testId: string;
  value: string;
}

/**
 * Drag one element onto another via synthetic pointer events.
 *
 * For pointer-based drag-and-drop (e.g. @dnd-kit tab reordering): dispatches
 * `pointerdown` on `fromTestId`, a short "wake" `pointermove` past the sensor's
 * activation distance, then a series of `pointermove`s toward `toTestId`'s
 * center, then `pointerup`. A frame is yielded after activation and between
 * moves so @dnd-kit can measure droppable rects and recompute the drop target
 * (`over`) — without those yields the drop reorders nothing. Unlike
 * {@link DragCommand} (a blind pixel delta), this targets a destination element.
 *
 * `toTestId` may be a **drag-only** target — e.g. the `PanelDropZone` edge/center
 * overlays (#2583), which mount only while a drag is active. When it is absent at
 * `pointerdown`, the gesture presses and wakes the sensor first, then resolves the
 * now-mounted target before stepping to it.
 */
export interface DragToCommand {
  action: "dragTo";
  fromTestId: string;
  toTestId: string;
  /**
   * Modifier keys held for the whole gesture — set on every pointer event from
   * the press to the release, as a real held key would be. The file browser
   * reads `altKey` to turn a drag-to-move into a copy.
   */
  modifiers?: DragModifiers;
  /**
   * Test ids to snapshot while the pointer is held over the target, after the
   * last move and before the release — the mid-drag UI (a drop-target highlight,
   * the floating drag chip) that is gone once the gesture ends. When present,
   * the response `value` is a {@link DragObservations} keyed by these ids.
   */
  observe?: string[];
}

/** Modifier keys a {@link DragToCommand} holds for its whole gesture. */
export interface DragModifiers {
  alt?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
}

/** One observed element while a `dragTo` hovers its target. */
export interface DragObservation {
  /** Whether an element with the test id was in the DOM at that moment. */
  exists: boolean;
  /** Its `textContent` (`null` when absent). */
  text: string | null;
  /** Every attribute on it (e.g. `data-drop-highlight`), empty when absent. */
  attributes: Record<string, string>;
}

/** The `value` of a `dragTo` that asked to `observe`: one entry per test id. */
export type DragObservations = Record<string, DragObservation>;

/**
 * Send input into a running terminal **session** (not a form field).
 *
 * An xterm terminal renders to a canvas, so {@link TypeCommand} cannot drive it.
 * This command routes `text` to the session's backend `send_input` — the same
 * choke point interactive keystrokes use — so line-ending normalization applies.
 * A trailing newline is appended for you (honoring the session's configured line
 * ending, exactly like pressing Enter), so `text: "ls"` runs `ls`. When `tabId`
 * is omitted the active tab's terminal is used.
 */
export interface TerminalInputCommand {
  action: "terminalInput";
  text: string;
  tabId?: string;
}

/** Whether an element with the given `data-testid` currently exists in the DOM. */
export interface ExistsCommand {
  action: "exists";
  testId: string;
}

/** Read the visible text content of the element with the given `data-testid`. */
export interface GetTextCommand {
  action: "getText";
  testId: string;
}

/** Read an arbitrary attribute of the element with the given `data-testid`. */
export interface GetAttributeCommand {
  action: "getAttribute";
  testId: string;
  attribute: string;
}

/**
 * Read the live *value* of an `<input>`, `<textarea>`, or `<select>`.
 *
 * Counterpart to {@link GetAttributeCommand}: a React-**controlled** field
 * updates the DOM *property* `.value`, not the markup `value` attribute, so
 * `getAttribute` reads the stale initial value. This returns `el.value` — what
 * the user/code actually set. Fails for elements without a value property or a
 * missing testid.
 */
export interface GetValueCommand {
  action: "getValue";
  testId: string;
}

/**
 * Read which element holds the keyboard focus (`document.activeElement`), e.g.
 * to check that a control kept or took the focus after an action (#8922).
 * Returns `{ testId, tag }`: the focused element's `data-testid` (`null` when
 * it has none) and its lower-case tag name (`body` when nothing is focused).
 */
export interface GetFocusedCommand {
  action: "getFocused";
}

/**
 * Read a *computed* CSS property of an element — including custom properties.
 *
 * `getAttribute` only sees inline/markup attributes, so it cannot observe the
 * effective `cursor`, a theme color, or a CSS variable resolved from a
 * stylesheet. This command runs `getComputedStyle(el).getPropertyValue(property)`
 * and returns the trimmed value. When `testId` is omitted the document root
 * (`:root` / `documentElement`) is read — the place theme custom properties like
 * `--bg-primary` are defined.
 */
export interface GetComputedStyleCommand {
  action: "getComputedStyle";
  /** Element to read; omit to read the document root (theme CSS variables). */
  testId?: string;
  /** CSS property name, e.g. `"cursor"` or a custom property `"--bg-primary"`. */
  property: string;
}

/**
 * Measure an element's layout box and overflow, and optionally its visible
 * descendants (#5535): the product run grades "fits on one line", "nothing is
 * clipped" and "the leaf folder is fully visible" from these numbers, which no
 * other verb exposes.
 *
 * `descendants: "buttons"` lists every `button` / `[role=button]` inside;
 * `"text"` lists every element that holds its own non-blank text node. Each
 * entry says whether it is rendered (non-zero box, not `display: none` /
 * `visibility: hidden`) and whether its own content overflows it
 * (`scrollWidth > clientWidth`, i.e. clipped or ellipsized) and its computed
 * `text-overflow`, which tells an ellipsized cut from a hard one.
 */
export interface MeasureElementCommand {
  action: "measureElement";
  testId: string;
  descendants?: "buttons" | "text";
}

/**
 * Scroll an element into view inside its scroll containers (#5857), so a
 * product-run capture shows a settings group that sits below the fold. Uses
 * `scrollIntoView({ block: "nearest" })`: an element already in view stays put.
 * Like a click, it waits briefly for the element to mount before it fails
 * (#6353).
 */
export interface ScrollIntoViewCommand {
  action: "scrollIntoView";
  testId: string;
}

/**
 * List the option values of a select without choosing one (#6277): the values
 * of a native `<select>`, or of the design-system `Select` (its Radix listbox is
 * opened, read and closed again). Selecting each candidate to probe for it
 * changed the form and left an editor dirty.
 */
export interface SelectOptionsCommand {
  action: "selectOptions";
  testId: string;
}

/**
 * Close every open Radix menu and `Select` listbox with Escape (#6277), the way
 * a user leaves one. An open menu makes the page under it inert, so one an
 * earlier test left open fails every later click as "covered by <html>". The
 * `value` names what was closed (empty when nothing was open), plus
 * `"body pointer-events: none"` when the page stays inert afterwards.
 */
export interface CloseMenusCommand {
  action: "closeMenus";
}

/** One box in a {@link MeasureElementCommand} result (CSS pixels, viewport-relative). */
export interface MeasuredBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The `value` of a {@link MeasureElementCommand}. */
export interface MeasuredElement {
  rect: MeasuredBox;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  title: string | null;
  text: string;
  items?: MeasuredItem[];
}

/** A descendant in a {@link MeasuredElement}. */
export interface MeasuredItem {
  testId: string | null;
  label: string | null;
  text: string;
  rect: MeasuredBox;
  visible: boolean;
  overflows: boolean;
  /** The computed `text-overflow` (`"clip"` or `"ellipsis"`), #5623. */
  textOverflow: string;
  /** The computed `background-color` (a filled primary vs a ghost button), #6691. */
  background: string;
}

/**
 * Whether the screen has finished rendering, for a screenshot (#5643).
 *
 * The product run captured editors and Settings while their lazy-loaded chunk
 * still showed the Suspense spinner, so the UI review graded a spinner. This
 * query waits `frames` animation frames (default 2) while watching the DOM, then
 * reports why the screen is *not* settled: a visible lazy-load fallback or
 * skeleton anywhere, a visible spinner or `aria-busy` element inside
 * `scopeTestId`, the `testId` element missing or not rendered, web fonts still
 * loading, or DOM changes during the idle frames. `settled` is true when
 * `reasons` is empty. Visible spinners and `aria-busy` elements outside the
 * scope are listed in `busy` but do not block (a connecting badge elsewhere is
 * legitimate). A frame that does not arrive within 200 ms (a throttled,
 * occluded webview) counts as passed and is reported in `throttledFrames`.
 */
export interface RenderSettledCommand {
  action: "renderSettled";
  /** The surface's own element that must be present and rendered. */
  testId?: string;
  /** Spinners and `aria-busy` elements inside this element block settling. */
  scopeTestId?: string;
  /** Animation frames that must pass with no DOM change (default 2, max 10). */
  frames?: number;
}

/** The `value` of a {@link RenderSettledCommand}. */
export interface RenderSettledResult {
  settled: boolean;
  /** Why the screen is not settled; empty when it is. */
  reasons: string[];
  /** `document.fonts.status` (`"loaded"` / `"loading"`), or `"unavailable"`. */
  fonts: string;
  /** Every visible busy indicator (blocking or not), described for evidence. */
  busy: string[];
  /** DOM mutations seen during the idle frames (terminal rows excluded). */
  mutations: number;
  /** Frames that timed out instead of arriving (a throttled webview). */
  throttledFrames: number;
}

/** A canvas pixel coordinate (backing-store pixels, not CSS pixels). */
export interface CanvasPoint {
  x: number;
  y: number;
}

/**
 * Sample RGBA pixels from a `<canvas>` carrying the given `data-testid`.
 *
 * Graphical remote-desktop sessions (VNC/RDP) render into a canvas, so no DOM
 * verb can see whether the remote framebuffer actually painted, and the
 * {@link ScreenshotCommand} DOM rasterizer does not capture canvas content
 * reliably. This reads `getImageData` at each requested point of the canvas's
 * **backing store** (its `width` × `height`, which for the remote-desktop canvas
 * in Fit/Match mode equals its CSS box). Returns
 * `{ width, height, pixels }`, where `pixels[i]` is `[r, g, b, a]` for
 * `points[i]`; pass no points to read just the size. Fails when the element is
 * missing, is not a canvas, has no 2D context, or a point is not an in-bounds
 * integer coordinate. Read-only and DOM-local, like the other query verbs.
 */
export interface SampleCanvasCommand {
  action: "sampleCanvas";
  testId: string;
  /** Integer backing-store coordinates to sample; omit to read only the size. */
  points?: CanvasPoint[];
}

/** The result of {@link SampleCanvasCommand}. */
export interface CanvasSample {
  /** Canvas backing-store width in pixels. */
  width: number;
  /** Canvas backing-store height in pixels. */
  height: number;
  /** One `[r, g, b, a]` tuple per requested point, in request order. */
  pixels: [number, number, number, number][];
}

/**
 * Drag an element by a pixel delta via synthetic mouse events.
 *
 * `click` cannot drive drag-to-resize handles or pointer-based reordering. This
 * command dispatches a `mousedown` on the element followed by `mousemove` and
 * `mouseup` on the document, offset by `(dx, dy)` from the element's center —
 * the exact sequence handlers like `useSidebarResize` listen for (they read
 * `event.clientX`). Only the delta matters, so the caller need not know absolute
 * coordinates.
 */
export interface DragCommand {
  action: "drag";
  testId: string;
  /** Horizontal drag distance in pixels (positive = right). */
  dx: number;
  /** Vertical drag distance in pixels (positive = down); defaults to 0. */
  dy?: number;
}

/**
 * Open the context menu of the element carrying the given `data-testid`.
 *
 * A left {@link ClickCommand} cannot reach right-click menus, so this dispatches a
 * bubbling `contextmenu` mouse event at the element's center — the same gesture a
 * real right-click produces. Radix's `ContextMenu` (and the native handler) opens
 * the menu, whose items carry their own stable `data-testid`s to click next.
 */
export interface ContextMenuCommand {
  action: "contextMenu";
  testId: string;
}

/**
 * Resize the application window to `width` × `height` logical pixels.
 *
 * The bridge runs inside the webview, so it drives the real Tauri window via
 * `getCurrentWindow().setSize(...)` — the only way to exercise resize-driven
 * behavior (xterm's fit addon re-fits the terminal and re-sizes the PTY when its
 * container resizes). Unlike the DOM-only verbs, this resolves against an
 * injected `resizeWindow` dep, so the live {@link TestBridge} wires the Tauri
 * call while unit tests supply a stub.
 */
export interface ResizeWindowCommand {
  action: "resizeWindow";
  /** Target inner width in logical pixels. */
  width: number;
  /** Target inner height in logical pixels. */
  height: number;
}

/**
 * Dispatch a keyboard key press (`keydown` + `keyup`).
 *
 * Targets the element with `testId` when given, else the focused element — so a
 * bare `pressKey("Escape")` dismisses an open menu/dialog via the document-level
 * key handlers (e.g. Radix's dismiss layer). `key` is a DOM key value such as
 * `"Escape"`, `"Enter"`, `"Tab"`, `"ArrowDown"`.
 */
export interface PressKeyCommand {
  action: "pressKey";
  key: string;
  testId?: string;
  /** Hold Ctrl during the press (e.g. `Ctrl+S`, `Ctrl+End`). */
  ctrl?: boolean;
  /** Hold Meta/Command during the press. */
  meta?: boolean;
  /** Hold Shift during the press. */
  shift?: boolean;
  /** Hold Alt/Option during the press. */
  alt?: boolean;
}

/**
 * Press a key in a terminal the way a real keystroke reaches it (#5966).
 *
 * xterm reads keys from its hidden input textarea, not from the terminal's
 * wrapper, so `pressKey` on a wrapper testId never reaches xterm's key handler
 * (or the app's `attachCustomKeyEventHandler` routing behind it). This verb
 * focuses the textarea of the terminal in `tabId` (the active tab when omitted)
 * and dispatches `keydown`, then — as a browser does when the keydown was not
 * cancelled — `keypress` for a printable key or Enter, then `keyup`, each with a
 * real legacy `keyCode`. So Enter in an ended terminal runs the session-end
 * strip's action, and a live terminal gets the key's bytes through xterm's
 * `onData`, as for a real key. Modifier flags as for {@link PressKeyCommand}.
 */
export interface TerminalKeyCommand {
  action: "terminalKey";
  key: string;
  tabId?: string;
  /** Hold Ctrl during the press. */
  ctrl?: boolean;
  /** Hold Meta/Command during the press. */
  meta?: boolean;
  /** Hold Shift during the press. */
  shift?: boolean;
  /** Hold Alt/Option during the press. */
  alt?: boolean;
}

/**
 * Move the active file editor's caret through Monaco's cursor **command API**.
 *
 * Monaco renders to a canvas, so `pressKey` can only reach it via a synthetic
 * arrow keydown on its hidden input — which moves the caret only when Monaco's
 * `textInputFocus` context key is set, requiring genuine input focus. An
 * occluded CI webview cannot guarantee that focus, so the keydown fires but the
 * caret never moves (the deterministic #2694 failure that survived three
 * key/focus/input-mode fixes). This verb instead invokes Monaco's core cursor
 * command directly through the store's `editorActions.moveCursor`, with no
 * keybinding resolution and no focus precondition, so it works identically on
 * every engine while still firing `onDidChangeCursorPosition` (→ `editorStatus`
 * Ln/Col → status bar) exactly as an arrow key would. Fails when no editor is
 * active. `direction` is `"up" | "down" | "left" | "right"`; `times` defaults 1.
 */
export interface EditorCursorCommand {
  action: "editorCursor";
  direction: "up" | "down" | "left" | "right";
  /** Number of single-step moves to apply; defaults to 1. */
  times?: number;
}

/**
 * Read the reconstructed text of a terminal's scrollback + viewport.
 *
 * When `tabId` is omitted the active tab's terminal is used. `joinFullWidthRows`
 * rejoins hard wraps at the terminal width (matching "Save to file" behavior).
 */
export interface ReadTerminalCommand {
  action: "readTerminal";
  tabId?: string;
  joinFullWidthRows?: boolean;
}

/**
 * Scroll a terminal's viewport by a number of logical lines (or to the bottom).
 *
 * An xterm terminal renders to a canvas with no scrollable DOM box, so neither
 * `click` nor a synthetic wheel event reliably moves its viewport. This routes
 * through xterm's own `scrollLines`/`scrollToBottom`, firing the same `onScroll`
 * event a mouse wheel would — which is what the terminal's auto-scroll guard
 * (#504) keys off to decide whether new output sticks to the bottom. `lines` is
 * signed: negative scrolls up (into scrollback), positive scrolls down. When
 * `toBottom` is true `lines` is ignored and the viewport jumps to the bottom.
 * When `tabId` is omitted the active tab's terminal is used.
 */
export interface ScrollTerminalCommand {
  action: "scrollTerminal";
  /** Signed line delta (negative = up into scrollback); ignored when `toBottom`. */
  lines?: number;
  /** Jump straight to the bottom (resumes auto-scroll), ignoring `lines`. */
  toBottom?: boolean;
  tabId?: string;
}

/**
 * Read a terminal's viewport scroll position: `{ viewportY, baseY }`.
 *
 * `viewportY` is the buffer line at the top of the visible area; `baseY` is the
 * top line when scrolled fully to the bottom. `viewportY < baseY` means the user
 * has scrolled up into the scrollback (auto-scroll suppressed); `viewportY ===
 * baseY` means pinned to the bottom. Lets a test assert auto-scroll behavior
 * without scraping the GPU canvas. When `tabId` is omitted the active tab is used.
 */
export interface GetTerminalViewportCommand {
  action: "getTerminalViewport";
  tabId?: string;
}

/**
 * Read xterm's buffer cell model (#3059): each cell's characters and column
 * width (2 = head of a wide character, 0 = the spacer cell after it, 1 =
 * narrow). Proves glyph layout `readTerminal`'s text cannot: CJK characters
 * occupying one wide cell, combining marks attached to their base cell, emoji
 * sequences kept intact. With `contains`, every buffer row whose text includes
 * it (scrollback too); without, the visible viewport rows. Returns
 * {@link TerminalCellRow}[]. Read-only. When `tabId` is omitted the active tab
 * is used.
 */
export interface ReadTerminalCellsCommand {
  action: "readTerminalCells";
  tabId?: string;
  /** Only rows whose text contains this; omitted = the visible viewport. */
  contains?: string;
}

/**
 * Replay an IME composition on a text control (#3059): the `keydown` 229 /
 * `compositionstart` / `compositionupdate` / `input` / `compositionend`
 * sequence a webview delivers, with the control's value updated in place the
 * way a real input method does (see `composition.ts`). The target is the
 * element tagged `testId` (an input or textarea, e.g. Monaco's `editor-input`),
 * or — without `testId` — the hidden input textarea of the terminal in `tabId`
 * (the active tab when omitted). Proves the committed text arrives once, with
 * no duplicate or partial commit; the native candidate window itself stays a
 * manual check. Test-mode only.
 */
export interface ComposeCommand {
  action: "compose";
  testId?: string;
  tabId?: string;
  /** Successive preedit strings, e.g. `["に", "にほ", "日本"]`. */
  updates: string[];
  /** The text the composition commits. */
  commit: string;
}

/**
 * Read a terminal's non-text state that the canvas hides (#4013): its OSC 133
 * command marks (#3415), its inline-image store, its xterm selection
 * (#6267) and its input's description and focus (#8513). Returns a
 * {@link TerminalInspection}. `commandMarks` /
 * `inlineImages` are `null` when the tab has no tracker / image controller
 * mounted, `selection` when nothing is selected. When `tabId` is omitted
 * the active tab is used.
 */
export interface InspectTerminalCommand {
  action: "inspectTerminal";
  tabId?: string;
}

/**
 * Read a terminal's real render-path measurements (#2988): the xterm grid, what
 * `FitAddon.proposeDimensions()` proposes for the laid-out container, the
 * renderer's measured cell size, which renderer is live, the text the DOM
 * renderer painted, and the gutter scrollbar's laid-out thumb geometry. Returns
 * a {@link TerminalMeasurement}. jsdom cannot produce any of these (no layout,
 * no canvas), so this is how the E2E harness asserts them against a real
 * WebView. Read-only. When `tabId` is omitted the active tab is used.
 */
export interface MeasureTerminalCommand {
  action: "measureTerminal";
  tabId?: string;
}

/**
 * Read the raw output stream a terminal was handed (#4931): everything written
 * to its xterm since the tab was registered, escapes included, so a test can
 * prove no setup / banner bytes were painted and then erased ("flashed")
 * before the prompt — which the buffer that `readTerminal` reads cannot show.
 * Returns a {@link TerminalOutputTap}; the head is bounded, the rest only
 * counted. Read-only. When `tabId` is omitted the active tab is used.
 */
export interface ReadTerminalOutputCommand {
  action: "readTerminalOutput";
  tabId?: string;
}

/**
 * Read the frontend Log Viewer's retained history (#4931), optionally only the
 * entries whose message contains `contains`. Returns {@link FrontendLogRecord}s
 * oldest first. Frontend DEBUG/INFO entries never reach the app's stdout log,
 * so this is how a test asserts on them (e.g. the terminal renderer
 * transitions and the absence of `webgl context lost`). Read-only.
 */
export interface ReadFrontendLogCommand {
  action: "readFrontendLog";
  contains?: string;
}

/**
 * Read the JavaScript errors the page produced (#5364): every
 * `unhandledrejection`, uncaught `error` and `console.error` since the bridge
 * chunk loaded. With `since` only the records whose `seq` is at least `since`
 * are returned; pass the previous answer's `cursor` to read just the new ones.
 * Returns a {@link JsErrorsResult}. `pageId` changes when the page reloads (its
 * buffer then restarts at `seq` 0). Read-only.
 */
export interface GetJsErrorsCommand {
  action: "getJsErrors";
  since?: number;
}

/**
 * Force a real GPU context loss on a terminal's WebGL renderer (#2988) via the
 * `WEBGL_lose_context` extension, so the harness can prove the renderer
 * degrades to the DOM renderer. Answers `true` when a live WebGL2 context was
 * found and lost, `false` when the terminal has none (already on the DOM
 * renderer). Test-mode only. When `tabId` is omitted the active tab is used.
 */
export interface LoseTerminalWebglContextCommand {
  action: "loseTerminalWebglContext";
  tabId?: string;
}

/**
 * Read back the pixels the terminal's WebGL renderer drew (#4970), in-process.
 * The bridge forces a full repaint and copies the WebGL canvas in the same
 * animation frame the renderer draws in (before the browser composites and
 * discards the drawing buffer), so it sees the GPU output even where the OS
 * window capture does not (the hosted macOS runners). Answers `null` when the
 * terminal has no WebGL canvas (it is on the DOM renderer). Test-mode only.
 * When `tabId` is omitted the active tab is used.
 */
export interface ReadTerminalWebglFrameCommand {
  action: "readTerminalWebglFrame";
  tabId?: string;
  /**
   * Force a full repaint first (default `true`). `false` reads what the app
   * drew on its own, for repaint grades.
   */
  repaint?: boolean;
}

/**
 * One WebGL canvas readback (#4970): `width` x `height` backing-store pixels,
 * `rgb` the base64 of `width * height * 3` bytes, row-major from the top-left.
 * The canvas spans the `.xterm-screen` box, so canvas pixel (x, y) is screen
 * CSS px (x, y) / `devicePixelRatio`.
 */
export interface TerminalWebglFrame {
  width: number;
  height: number;
  devicePixelRatio: number;
  rgb: string;
}

/**
 * Read a slice of the app store. `path` is an optional dot-path into the state
 * (e.g. `"activePanelId"` or `"rootPanel.activeTabId"`). When omitted, a curated
 * snapshot of serializable state is returned.
 */
export interface GetStateCommand {
  action: "getState";
  path?: string;
}

/**
 * Capture a PNG screenshot of the rendered app, returned as a data URL.
 *
 * Some carve-outs are manual only because the in-webview bridge can't *see* the
 * rendered UI (pixel geometry, theme rendering). This rasterizes the live DOM to
 * a `data:image/png;base64,…` string, so a test can attach visual evidence and
 * the failure-artifact bundle can include a snapshot of the moment a test failed.
 * Like {@link ResizeWindowCommand} it resolves against an injected `screenshot`
 * dep, so the live {@link TestBridge} wires the real rasterizer while unit tests
 * supply a stub. The DOM-rasterization path does **not** capture the xterm GPU
 * canvas or native OS dialogs — terminal content is read via
 * {@link ReadTerminalCommand} instead.
 */
export interface ScreenshotCommand {
  action: "screenshot";
}

/**
 * Emit a Tauri event into the running app — the bridge's only non-DOM injector.
 *
 * Every other verb drives the UI from the outside (DOM events, terminal input),
 * so UI that is reachable *only* via a backend-originated event cannot be tested
 * at all. The deferred-update banner is the motivating case (#1520): it renders
 * from the `agentUpdates` store slice, which is fed exclusively by the
 * `agent-update-available` event an agent's 24h update timer raises — not
 * replayed on attach, so no amount of clicking surfaces it.
 *
 * This dispatches `event` with `payload` through the same Tauri event bus the
 * backend emits on, so the app's real `listen` subscriptions and store-folding
 * hooks run untouched — the test injects the *stimulus*, not the state. Prefer
 * it over reaching into the store: the app's own event handling stays covered.
 *
 * **Test-mode only.** Like every bridge verb this is reachable only while the
 * bridge is installed ({@link isTestBridgeEnabled}); the live {@link TestBridge}
 * additionally re-checks test mode before touching the bus, because this is the
 * one verb whose blast radius reaches the backend. Unit tests inject a stub via
 * the `emitEvent` dep.
 */
export interface EmitEventCommand {
  action: "emitEvent";
  /** Tauri event name, e.g. `"agent-update-available"`. */
  event: string;
  /** Event payload, serialized as-is; omit for a payload-less event. */
  payload?: unknown;
}

/**
 * Attach to a projection-substrate region (#2149) and start recording its
 * pushed frames — the app-side of the projection-assertion harness (#2164).
 *
 * The substrate's diff frames ride a per-region Tauri IPC channel, invisible to
 * the DOM- and store-facing verbs; this subscribes through the real transport +
 * {@link import("@/services/transport").ProjectionClient} cache and buffers every
 * raw frame so the synchronous Python harness can poll and assert them. Returns
 * `{ subscriptionId, region, snapshot, frames, cache, dropRemaining }` — the id
 * is passed to the other `projection*` verbs. Resolves against an injected
 * `projection` dep, so unit tests supply a fake transport-backed recorder.
 */
export interface ProjectionSubscribeCommand {
  action: "projectionSubscribe";
  region: string;
}

/**
 * Dispatch an intent over the substrate's channel-1 (`intent_dispatch`),
 * returning the {@link import("@/services/transport").IntentAck} receipt.
 *
 * The result of an accepted intent is never inline — it arrives as a diff frame
 * on the affected region, recorded against any active
 * {@link ProjectionSubscribeCommand}. `intentId` / `clientId` are minted when
 * omitted.
 */
export interface ProjectionDispatchCommand {
  action: "projectionDispatch";
  /** Dotted `<domain>.<action>`, e.g. `"diag.increment"`. */
  kind: string;
  /** Kind-specific payload; defaults to `{}`. */
  payload?: unknown;
  intentId?: string;
  clientId?: string;
}

/**
 * Abruptly sever a connected agent's transport in-process (test-bridge only,
 * #2573) to drive the agent-reconnect UI grade (#2574).
 *
 * The bridge has no generic "invoke a Tauri command" verb by design, so the one
 * test-only sever primitive needed by the automated reconnect grade is exposed
 * as its own named verb — mirroring {@link EmitEventCommand}, the only other verb
 * whose blast radius reaches the backend. It calls the `test_sever_agent_transport`
 * Tauri command, which itself refuses unless the app was launched with the test
 * bridge enabled (`TERMIHUB_TEST_BRIDGE_PORT`), so a production launch can never
 * reach the sever. Unlike a clean `disconnect_agent` (user-cancel), the agent's
 * I/O task stays alive and takes the reconnect path, re-attaching any surviving
 * daemon sessions — exactly what a real transport drop produces.
 *
 * Returns `true` when a live agent received the sever, `false` for an unknown or
 * already-dead agent. Resolves against an injected `severAgentTransport` dep, so
 * unit tests supply a stub and the verb fails with a clear "not available" error
 * outside the harness.
 */
export interface SeverAgentTransportCommand {
  action: "severAgentTransport";
  /** Id of the connected agent whose transport to sever. */
  agentId: string;
}

/**
 * Read the DSR / CTS / CD / RI input lines of a direct serial session from the
 * device (#6770), so a guided serial test on a loopback adapter (DTR→DSR,
 * RTS→CTS) asserts the output levels instead of asking the operator.
 *
 * Read-only: it calls the `get_serial_input_lines` Tauri command, which only
 * reads the modem-status lines and never changes the port. Resolves to `null`
 * for an unknown session, any other connection type and an agent-hosted serial
 * session. Resolves against an injected `readSerialInputLines` dep, so unit
 * tests supply a stub and the verb fails with a clear "not available" error
 * outside the harness.
 */
export interface ReadSerialInputLinesCommand {
  action: "readSerialInputLines";
  /** Backend session id of the serial tab (its `session-lifecycle` `sessionId`). */
  sessionId: string;
}

/**
 * Request that **this** window close, exactly as the OS title-bar close button
 * would (multi-window, #3720).
 *
 * A native window's close has no DOM control, so the multi-window journeys
 * (close-with-live-tabs decision dialog, per-OS quit policy — #1903) cannot be
 * reached through the DOM verbs. This verb calls Tauri's `getCurrentWindow().close()`,
 * which emits the same `close-requested` event a real close does — so the app's
 * own interceptor (`prepareWindowClose`) decides whether to prompt, detach, or
 * destroy. It never force-destroys.
 *
 * The close is **deferred** until after the response is sent: a window that
 * closes straight away tears its bridge socket down, and the runner would
 * otherwise see "bridge connection closed" instead of `ok`. Resolves against an
 * injected `closeWindow` dep, so unit tests supply a stub and the verb fails with
 * a clear "not available" error outside the harness.
 */
export interface CloseWindowCommand {
  action: "closeWindow";
}

/**
 * List the app's open native windows from the backend window registry
 * (`list_windows`, #1900): `[{ label, tabCount?, activeTabTitle? }, …]`, main first.
 *
 * Complements the runner's own view (which windows have a bridge connection):
 * this is the backend's authoritative set, so a test can assert that a window
 * really closed or that a restore spawned the expected windows. Resolves against
 * an injected `listWindows` dep; fails with "not available" outside the harness.
 */
export interface ListWindowsCommand {
  action: "listWindows";
}

/** A rectangle in physical screen pixels. */
export interface ScreenRectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One monitor, as {@link WindowGeometry} reports it (physical pixels). */
export interface MonitorGeometry {
  /** The OS's name for the monitor, or `null`. */
  name: string | null;
  /** Physical pixels per logical pixel on this monitor. */
  scaleFactor: number;
  /** The whole monitor. */
  bounds: ScreenRectPx;
  /** The part windows may occupy (no menu bar, dock or taskbar). */
  workArea: ScreenRectPx;
}

/** This window's geometry and every monitor, returned by `windowGeometry`. */
export interface WindowGeometry {
  /** This window's label (`main`, `win-1`, …). */
  label: string;
  /** Physical pixels per logical pixel for this window. */
  scaleFactor: number;
  /** The outer frame, title bar and borders included. */
  outer: ScreenRectPx;
  /** The content (webview) area. */
  inner: ScreenRectPx;
  monitors: MonitorGeometry[];
}

/**
 * Read this window's outer and inner rect, its scale factor and every
 * monitor's bounds and work area, all in physical screen pixels (#7064).
 *
 * The tab tear-off grades assert where a window opened or moved to (under the
 * release point, fully on a monitor), which no DOM verb can see. Read-only.
 * Resolves against an injected `windowGeometry` dep; fails with "not
 * available" outside the harness.
 */
export interface WindowGeometryCommand {
  action: "windowGeometry";
}

/**
 * Move this window's outer top-left corner to `(x, y)` in physical screen
 * pixels (#7064), so a grade can lay two windows out side by side before a real
 * OS drag. Resolves against an injected `moveWindow` dep, which calls the
 * test-bridge-only `test_move_window` command; outside the harness the verb
 * fails with "not available".
 */
export interface MoveWindowCommand {
  action: "moveWindow";
  /** Outer left edge, physical screen pixels. */
  x: number;
  /** Outer top edge, physical screen pixels. */
  y: number;
}

/**
 * Read one chunk of the frontend's Istanbul coverage (`window.__coverage__`) for
 * the harness's coverage collection (#3657).
 *
 * Only a build made with `TERMIHUB_FRONTEND_COVERAGE=1` has that global (see
 * `scripts/internal/vite-coverage-plugin.mjs`); otherwise the value is `null`.
 * The serialized coverage can be many MiB, larger than is sensible for one
 * bridge frame, so it is read in chunks: `offset: 0` (or no offset) takes a
 * fresh JSON snapshot and returns its first chunk, later offsets page through
 * that same snapshot. The value is a {@link CoverageChunk}.
 */
export interface ReadCoverageCommand {
  action: "readCoverage";
  /** Character offset into the snapshot; 0 or absent starts a new snapshot. */
  offset?: number;
}

/** One page of a serialized coverage snapshot, returned by `readCoverage`. */
export interface CoverageChunk {
  /** Total length of the serialized snapshot, in characters. */
  total: number;
  /** Offset of `chunk` within the snapshot. */
  offset: number;
  /** The snapshot's characters from `offset` (at most the chunk size). */
  chunk: string;
}

/**
 * Quit the app through `AppHandle::exit(0)` (#3657), so the process exits
 * normally and an LLVM-instrumented build writes its `.profraw` file. A killed
 * process writes nothing, which is why the harness asks for this before it
 * stops an instrumented app.
 *
 * Deferred until after the response is sent, like `closeWindow`. Resolves
 * against an injected `exitApp` dep, which calls the test-bridge-only
 * `test_exit_app` command; outside the harness the verb fails with "not
 * available".
 */
export interface ExitAppCommand {
  action: "exitApp";
}

/**
 * Pre-program the next native open or save dialog's result (test bridge only,
 * #4122), so a flow behind an OS file dialog runs without an operator.
 *
 * The next `open` / `save` from `@/services/nativeDialog` returns `path`
 * without showing a dialog, or `null` (a cancel) when `path` is absent. For a
 * path, the verb first asks the test-bridge-only `test_allow_dialog_path`
 * command for the fs-scope grant a real pick makes, so the app's following
 * `writeTextFile` / `readTextFile` works. One stub per kind is pending at a
 * time; a newer one replaces it. Resolves against an injected
 * `stubNativeDialog` dep; outside the harness the verb fails with "not
 * available".
 */
export interface StubNativeDialogCommand {
  action: "stubNativeDialog";
  /** Which dialog the stub answers. A folder picker is an `open` dialog. */
  kind: "open" | "save";
  /** Absolute path the dialog returns; absent = the operator cancelled. */
  path?: string;
}

/** Read a subscription's current recorded frames + cache state by id. */
export interface ProjectionStateCommand {
  action: "projectionState";
  subscriptionId: string;
}

/**
 * Schedule the next `count` delivered diffs on a subscription to be dropped
 * before they reach its cache — the forced-gap control. The dropped diffs are
 * still recorded, so the next diff trips the real gap → resync re-baseline.
 */
export interface ProjectionDropNextCommand {
  action: "projectionDropNext";
  subscriptionId: string;
  count: number;
}

/** Re-baseline a subscription's cache from the backend; returns its new state. */
export interface ProjectionResyncCommand {
  action: "projectionResync";
  subscriptionId: string;
}

/** Detach one projection subscription (idempotent). */
export interface ProjectionUnsubscribeCommand {
  action: "projectionUnsubscribe";
  subscriptionId: string;
}

/** A terminal viewport scroll position, returned by `getTerminalViewport`. */
export interface TerminalViewport {
  /** Buffer line shown at the top of the visible area. */
  viewportY: number;
  /** Buffer line shown at the top when scrolled fully to the bottom. */
  baseY: number;
}

/** One OSC 133 command as {@link InspectTerminalCommand} reports it. */
export interface InspectedCommand {
  /** `prompt` / `input` / `running` / `finished`. */
  state: string;
  /** Exit code from the `D` mark; `null` when unknown or unfinished. */
  exitCode: number | null;
}

/** A terminal's hidden state, returned by `inspectTerminal`. */
export interface TerminalInspection {
  commandMarks: {
    /** Tracked commands, oldest first. Empty when the shell emits no OSC 133. */
    commands: InspectedCommand[];
    /** What "Copy Last Command Output" would copy; `null` when nothing. */
    lastCommandOutput: string | null;
  } | null;
  inlineImages: {
    /** Whether the image addon is loaded (the Inline Images setting is on). */
    active: boolean;
    /** MB of decoded image data stored — above 0 once an image was stored. */
    storageUsage: number;
  } | null;
  /**
   * The text xterm has selected (what Copy would copy, #6267); `null` when
   * nothing is selected.
   */
  selection: string | null;
  /**
   * The terminal's hidden input (#8513): its `aria-describedby`, the text of
   * the element(s) that names (`null` when none), and whether it has focus.
   * `null` when no xterm input is mounted.
   */
  input: {
    describedBy: string | null;
    description: string | null;
    focused: boolean;
  } | null;
}

/** One xterm buffer cell, as {@link ReadTerminalCellsCommand} reports it. */
export interface TerminalCell {
  /** Column index in the row. */
  x: number;
  /** The cell's characters: a base plus any attached combining/zero-width marks. */
  chars: string;
  /** Column width: 2 = wide character head, 0 = its spacer cell, 1 = narrow. */
  width: number;
  /**
   * The colour the cell's glyph paints in, resolved through the terminal's
   * theme palette (ANSI 0-15 from the theme, 16-255 from the xterm cube and
   * grey ramp, truecolour as-is, default as the theme foreground), after
   * inverse video (#4937).
   */
  fg: string;
  /** The colour the cell's background paints in, resolved like {@link fg}. */
  bg: string;
  /** Whether the cell is bold (SGR 1). */
  bold: boolean;
}

/** One buffer row's cell model, returned by `readTerminalCells`. */
export interface TerminalCellRow {
  /** Absolute buffer line index (scrollback included). */
  y: number;
  /** The row's text, trailing whitespace trimmed. */
  text: string;
  /** The row's cells up to its last glyph. */
  cells: TerminalCell[];
}

/** A `{ cols, rows }` terminal grid size. */
export interface TerminalGrid {
  cols: number;
  rows: number;
}

/** The gutter scrollbar's live geometry, as laid out by the WebView. */
export interface TerminalScrollbarMeasurement {
  /** Laid-out height of the scrollbar gutter (the track), in CSS px. */
  trackHeight: number;
  /** Whether the thumb is displayed (the buffer has scrollback). */
  thumbVisible: boolean;
  /** Laid-out thumb height in CSS px (`0` when hidden). */
  thumbHeight: number;
  /** Laid-out thumb top relative to the gutter's top, in CSS px. */
  thumbTop: number;
  /** Gutter left edge relative to the terminal container's left, in CSS px. */
  gutterLeft: number;
  /** Laid-out gutter width, in CSS px. */
  gutterWidth: number;
  /** Thumb left edge relative to the container's left (`0` when hidden). */
  thumbLeft: number;
  /** Laid-out thumb width in CSS px (`0` when hidden). */
  thumbWidth: number;
  /** The thumb's computed `background-color` (the at-rest colour unless hovered). */
  thumbColor: string;
}

/**
 * Where a terminal's text paints and what is behind it (#4930). Positions are
 * relative to the terminal container's top-left, in CSS px.
 */
export interface TerminalPaint {
  /** Right edge of the visible text area; `null` before xterm has a screen. */
  textRight: number | null;
  /** Bottom of the last grid row (`rows x cell height` below the screen top). */
  rowsBottom: number | null;
  /** The computed background behind the cells (the container's, or the first painted ancestor's). */
  containerBackground: string;
  /** The background xterm's theme paints the cells with; `null` when unset. */
  themeBackground: string | null;
  /** Whether horizontal-scroll mode is on. */
  horizontalScroll: boolean;
  /** Bottom of the scroll viewport's client area (above any horizontal bar). */
  viewportClientBottom: number | null;
  /** Laid-out height of the native horizontal scrollbar (`0` when none). */
  hscrollBarHeight: number;
  /** Strip reserved under the last row for that bar (`.xterm` padding-bottom; `0` outside horizontal mode). */
  hscrollReserve: number;
}

/** One rendered xterm decoration (OSC 133 gutter bar, prompt flash), #4930. */
export interface TerminalDecoration {
  /** The element's classes (e.g. `terminal-command-mark--failure`). */
  classes: string[];
  /** Its computed `background-color`. */
  background: string;
  /** Its computed `mask-image` (`"none"` when unset) — the failure mark's notch shape (#5640, #5854). */
  maskImage: string;
  /** Its `title` — a command mark's hover text (exit code, run time; #5854); `""` when unset. */
  title: string;
  /** CSS px of the pointer area it answers to: its rect grown by a transparent `::after` (#5854). */
  hitArea: { width: number; height: number };
  /** Horizontal px from its right edge to the cell grid's left edge; `null` without a screen. */
  gapToText: number | null;
  /**
   * CSS px of its width that is not clipped by an ancestor's overflow (#5693):
   * equal to `width` when the whole bar shows, `0` when it is cut off entirely.
   */
  visibleWidth: number;
  /** Rect relative to the terminal container's top-left, in CSS px. */
  top: number;
  left: number;
  width: number;
  height: number;
}

/** A rect in the page's CSS px, relative to the viewport's top-left. */
export interface PageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The page's own size and pixel ratio (#4937): a native window capture is in
 * device px, so a test maps a {@link PageRect} into it with these.
 */
export interface PageMetrics {
  devicePixelRatio: number;
  innerWidth: number;
  innerHeight: number;
}

/** A terminal's real render-path state, returned by `measureTerminal`. */
export interface TerminalMeasurement {
  /** The xterm grid the terminal (and its PTY) is sized to. */
  grid: TerminalGrid;
  /** What `FitAddon.proposeDimensions()` proposes now; `null` when it cannot measure. */
  proposed: TerminalGrid | null;
  /** The renderer's measured CSS cell size; `null` when the private path is gone. */
  cell: { width: number | null; height: number | null };
  /** Laid-out size of the terminal container, in CSS px. */
  container: { width: number; height: number };
  /** The live renderer as advertised on the container (`webgl` / `dom`). */
  renderer: string | null;
  /**
   * Whether the terminal element is mounted in its tab's panel slot rather than
   * parked off screen (#5620). `false` means the tab shows nothing, whatever the
   * buffer or the WebGL canvas holds.
   */
  slotted: boolean;
  /** Backing-store size of the WebGL canvas; `null` when no WebGL canvas is mounted. */
  webglCanvas: { width: number; height: number } | null;
  /** Text of each row the DOM renderer painted; `null` when it is not mounted. */
  domRows: string[] | null;
  /** The gutter scrollbar; `null` when the gutter is not mounted. */
  scrollbar: TerminalScrollbarMeasurement | null;
  /** Text-area edges and backgrounds (#4930). */
  paint: TerminalPaint;
  /** Rendered decorations, in DOM order (#4930). */
  decorations: TerminalDecoration[];
  /** Where the cell grid (`.xterm-screen`) sits in the page; `null` before xterm has a screen (#4937). */
  screenRect: PageRect | null;
  /**
   * The part of the page the cell grid can show through (#5065): the window
   * clipped by every ancestor that clips its overflow. Columns of the grid right
   * of it are cut off. `null` before xterm has a screen.
   */
  visibleRect: PageRect | null;
  /**
   * Right edge (page px) of the text the DOM renderer painted (#5065): its
   * glyphs, not its cells, so a row drawn wider than its cells shows here.
   * `null` when the DOM renderer has no rows mounted (WebGL is live).
   */
  domTextRight: number | null;
  /**
   * The font's character cell (#5082): `measured` is what xterm last measured
   * and fits with; `current` is what the same measurement gives now. They
   * differ when a web font loaded after xterm measured the fallback font.
   * `current` is `null` where xterm cannot measure with canvas text metrics.
   */
  charCell: {
    measured: { width: number; height: number } | null;
    current: { width: number; height: number } | null;
  };
  /**
   * xterm's live font size option, in CSS px; `null` when it is not set. A
   * rendered cell width rounds to whole device pixels, so two sizes can share
   * one width (WebKitGTK at DPR 1); this tells them apart (#9238).
   */
  fontSize: number | null;
  /** The page's size and device pixel ratio (#4937). */
  page: PageMetrics;
  /** Scroll position, as `getTerminalViewport` reports it. */
  viewportY: number;
  baseY: number;
}

/** A terminal's recorded output stream, returned by `readTerminalOutput`. */
export interface TerminalOutputTap {
  /** The start of the stream, decoded, escapes intact (bounded). */
  output: string;
  /** Data units written so far: characters for string writes, bytes for binary ones. */
  written: number;
  /** Number of `write` calls recorded. */
  writes: number;
  /** Whether more was written than `output` holds. */
  truncated: boolean;
  /** Milliseconds since the last write; `null` before the first one. */
  msSinceLastWrite: number | null;
}

/** One JavaScript error the page produced, returned by `getJsErrors`. */
export interface JsErrorRecord {
  /** Position in the page's buffer; increases by one per record. */
  seq: number;
  timestampMs: number;
  kind: "unhandledrejection" | "error" | "console.error";
  message: string;
  /** The first few stack frames, when the value carried a stack. */
  stack?: string;
}

/** The value of a {@link GetJsErrorsCommand}. */
export interface JsErrorsResult {
  /** Identifies this page load; a new id means the buffer restarted. */
  pageId: string;
  /** The `seq` the next record will get: pass it as `since` next time. */
  cursor: number;
  /** Records evicted from the bounded buffer so far. */
  dropped: number;
  errors: JsErrorRecord[];
}

/** One frontend Log Viewer entry, returned by `readFrontendLog`. */
export interface FrontendLogRecord {
  timestampMs: number;
  level: string;
  target: string;
  message: string;
}

/**
 * Read what OS-level input reached the webview, plus the geometry needed to aim
 * it (#4935).
 *
 * The harness injects real OS key and pointer events at the test instance's PID
 * (`termihub_harness.os_input`). This verb arms a capture-phase recorder of the
 * document's key/pointer events (lazily, on first use) and returns the recorded
 * events, each with `isTrusted` so a grade can prove the input came from the OS
 * rather than from the bridge's synthetic dispatch. With `testId` it also returns
 * that element's client rect, which the harness maps to screen coordinates using
 * a calibration move. `reset` clears the recording first.
 */
export interface OsInputProbeCommand {
  action: "osInputProbe";
  /** Element whose client rect (CSS pixels) to include as `rect`. */
  testId?: string;
  /** Clear the events recorded so far (after returning nothing older). */
  reset?: boolean;
  /**
   * Client points (CSS pixels) to hit-test against `testId`'s element (#5610):
   * the value's `hits` says, per point, whether a real click there would land
   * on the element, or on something laid over it (a toast, a notice).
   */
  points?: { x: number; y: number }[];
}

/** What a real click at one {@link OsInputProbeCommand} point would land on. */
export interface OsInputProbeHit {
  /** `true` when the topmost element there is the element or inside it. */
  inside: boolean;
  /** `data-testid` of the nearest tagged ancestor of the topmost element. */
  testId?: string;
}

/** One key/pointer event the {@link OsInputProbeCommand} recorder saw. */
export interface OsInputProbeEvent {
  type: string;
  /** `true` only for events the browser received from the OS. */
  isTrusted: boolean;
  timeStamp: number;
  /** `data-testid` of the nearest tagged ancestor of the event target. */
  testId?: string;
  key?: string;
  code?: string;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  repeat?: boolean;
  capsLock?: boolean;
  clientX?: number;
  clientY?: number;
  screenX?: number;
  screenY?: number;
  button?: number;
}

/** The value of an {@link OsInputProbeCommand}. */
export interface OsInputProbeResult {
  events: OsInputProbeEvent[];
  devicePixelRatio: number;
  innerWidth: number;
  innerHeight: number;
  /** Whether the document currently has OS focus (`document.hasFocus()`). */
  hasFocus: boolean;
  rect?: { left: number; top: number; width: number; height: number };
  /** One entry per requested point, when `testId` and `points` were given. */
  hits?: OsInputProbeHit[];
}

/**
 * Render an element as hovered without moving the OS pointer (#5538).
 *
 * A synthetic event never sets `:hover`, so this clones every `:hover` rule the
 * app ships into a bridge-owned stylesheet keyed on an attribute and sets that
 * attribute on the element and its ancestors: the browser then paints and
 * computes the real hover rules. Without `testId` it clears a forced hover. The
 * value is `{ rules }`, the number of `:hover` rules cloned (`0` when cleared).
 */
export interface ForceHoverCommand {
  action: "forceHover";
  /** Element to hover; absent = clear the forced hover. */
  testId?: string;
}

/** The value of a {@link ForceHoverCommand}. */
export interface ForceHoverResult {
  rules: number;
}

/**
 * Point at one terminal cell with the mouse (#8871, #8940): `"hover"` moves
 * the pointer there (`mousemove`), `"click"` also presses and releases the
 * left button. Links in terminal output (URLs, OSC 8 hyperlinks, file paths)
 * show only under the pointer and open only on Cmd+click (macOS) or
 * Ctrl+click (elsewhere), which the element-centred `click` cannot reach.
 * `y` is a buffer line (the `y` of `readTerminalCells`) in the visible
 * viewport, `col` a 0-based column. `linkModifier` holds the key that opens a
 * link on every event. Returns a {@link PointTerminalResult}. Test-mode only.
 * When `tabId` is omitted the active tab is used.
 */
export interface PointTerminalCommand {
  action: "pointTerminal";
  tabId?: string;
  /** Buffer line of the cell (absolute, as `readTerminalCells` reports it). */
  y: number;
  /** 0-based column of the cell. */
  col: number;
  gesture: "hover" | "click";
  /** Hold Cmd (macOS) / Ctrl (elsewhere), the key that opens a terminal link. */
  linkModifier?: boolean;
}

/** The value of a {@link PointTerminalCommand}. */
export interface PointTerminalResult {
  /**
   * The terminal's hover tip after the gesture (#9861): the hovered link's
   * target and the key that opens it, `null` while no link is hovered.
   */
  title: string | null;
}

/** The full set of commands the bridge understands. */
export type BridgeCommand =
  | ClickCommand
  | DoubleClickCommand
  | ResizeWindowCommand
  | TypeCommand
  | SelectCommand
  | ContextMenuCommand
  | PressKeyCommand
  | TerminalKeyCommand
  | EditorCursorCommand
  | TerminalInputCommand
  | ExistsCommand
  | GetTextCommand
  | GetAttributeCommand
  | GetValueCommand
  | GetFocusedCommand
  | GetComputedStyleCommand
  | MeasureElementCommand
  | ScrollIntoViewCommand
  | SelectOptionsCommand
  | CloseMenusCommand
  | RenderSettledCommand
  | SampleCanvasCommand
  | DragCommand
  | DragToCommand
  | ReadTerminalCommand
  | ScrollTerminalCommand
  | GetTerminalViewportCommand
  | InspectTerminalCommand
  | ReadTerminalCellsCommand
  | ComposeCommand
  | MeasureTerminalCommand
  | PointTerminalCommand
  | LoseTerminalWebglContextCommand
  | ReadTerminalWebglFrameCommand
  | ReadTerminalOutputCommand
  | ReadFrontendLogCommand
  | GetJsErrorsCommand
  | GetStateCommand
  | ScreenshotCommand
  | EmitEventCommand
  | SeverAgentTransportCommand
  | ReadSerialInputLinesCommand
  | CloseWindowCommand
  | ListWindowsCommand
  | WindowGeometryCommand
  | MoveWindowCommand
  | OsInputProbeCommand
  | ForceHoverCommand
  | ReadCoverageCommand
  | ExitAppCommand
  | StubNativeDialogCommand
  | ProjectionSubscribeCommand
  | ProjectionDispatchCommand
  | ProjectionStateCommand
  | ProjectionDropNextCommand
  | ProjectionResyncCommand
  | ProjectionUnsubscribeCommand;

/** The discriminator literal of any {@link BridgeCommand}. */
export type BridgeAction = BridgeCommand["action"];

/**
 * The result of dispatching a {@link BridgeCommand}.
 *
 * `ok` is the single field an agent must check. On success, query commands place
 * their result in `value`; action commands (`click`, `type`, `terminalInput`)
 * return `ok` with no `value`. On failure, `error` carries an agent-readable
 * reason.
 */
export interface BridgeResponse {
  ok: boolean;
  /** Echoes the originating command's action for correlation. */
  action: BridgeAction;
  /** Query result payload (text, boolean, terminal content, state slice). */
  value?: unknown;
  /** Human/agent-readable failure reason; present only when `ok` is false. */
  error?: string;
}
