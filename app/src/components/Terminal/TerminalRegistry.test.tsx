import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { SearchAddon, ISearchResultChangeEvent } from "@xterm/addon-search";
import { TerminalPortalProvider, useTerminalRegistry, PASTE_DEBOUNCE_MS } from "./TerminalRegistry";
import { LargePasteDialog } from "./LargePasteDialog";
import { sendInput } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import type { TerminalTab } from "@/types/terminal";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({ yellow: "#e5e510", brightYellow: "#f5f543" })),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

const mockReadClipboard = vi.fn().mockResolvedValue("");
const mockWriteClipboard = vi.fn().mockResolvedValue(undefined);

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: (...args: unknown[]) => mockReadClipboard(...args),
  writeText: (...args: unknown[]) => mockWriteClipboard(...args),
}));

/** Creates a mock xterm instance with configurable selection state. */
function createMockXterm(selection?: string): XTerm {
  return {
    hasSelection: vi.fn(() => selection !== undefined),
    getSelection: vi.fn(() => selection ?? ""),
    // Immediately invoke the optional write callback so downstream logic (e.g.
    // clearTerminal) that chains work in the callback can be tested synchronously.
    write: vi.fn((_data: unknown, cb?: () => void) => cb?.()),
    clear: vi.fn(),
    scrollToBottom: vi.fn(),
    refresh: vi.fn(),
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        length: 1,
        // At the bottom by default (viewportY === baseY).
        viewportY: 0,
        baseY: 0,
        getLine: vi.fn(() => ({ translateToString: () => "line content" })),
      },
    },
  } as unknown as XTerm;
}

/** Creates a minimal mock FitAddon for testing. `proposeDimensions` defaults to
 * a healthy, non-degenerate size so the #2700 proposed-dims guard permits the
 * fit; pass a smaller size to simulate a collapsed (mid-reparent) container. */
function createMockFitAddon(proposed: { cols: number; rows: number } = { cols: 80, rows: 24 }) {
  return { fit: vi.fn(), proposeDimensions: vi.fn(() => proposed) } as unknown as FitAddon;
}

let container: HTMLDivElement;
let root: Root;
let registryActions: ReturnType<typeof useTerminalRegistry>;

/** Test component that captures registry context for assertions. */
function TestConsumer() {
  registryActions = useTerminalRegistry();
  return null;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root.render(
      <TerminalPortalProvider>
        <TestConsumer />
      </TerminalPortalProvider>
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("getTerminalSelection", () => {
  it("returns undefined when no terminal is registered for the tabId", () => {
    expect(registryActions.getTerminalSelection("nonexistent")).toBeUndefined();
  });

  it("returns undefined when the terminal has no selection", () => {
    const xterm = createMockXterm(undefined);
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-1", el, xterm, createMockFitAddon());
    });

    expect(registryActions.getTerminalSelection("tab-1")).toBeUndefined();
    expect(xterm.hasSelection).toHaveBeenCalled();
  });

  it("returns the selection text when the terminal has a selection", () => {
    const xterm = createMockXterm("selected text");
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-1", el, xterm, createMockFitAddon());
    });

    expect(registryActions.getTerminalSelection("tab-1")).toBe("selected text");
    expect(xterm.hasSelection).toHaveBeenCalled();
    expect(xterm.getSelection).toHaveBeenCalled();
  });
});

describe("isMouseReportingActive (#3801)", () => {
  function registerWithMode(mouseTrackingMode: string) {
    const xterm = { ...createMockXterm(), modes: { mouseTrackingMode } } as unknown as XTerm;
    act(() => {
      registryActions.register("tab-1", document.createElement("div"), xterm, createMockFitAddon());
    });
  }

  it("is false when no terminal is registered for the tabId", () => {
    expect(registryActions.isMouseReportingActive("nonexistent")).toBe(false);
  });

  it("is false while the app has not enabled mouse reporting", () => {
    registerWithMode("none");
    expect(registryActions.isMouseReportingActive("tab-1")).toBe(false);
  });

  it.each(["x10", "vt200", "drag", "any"])("is true in %s tracking mode", (mode) => {
    registerWithMode(mode);
    expect(registryActions.isMouseReportingActive("tab-1")).toBe(true);
  });
});

describe("copySelectionToClipboard", () => {
  beforeEach(() => {
    mockWriteClipboard.mockClear();
  });

  it("does not write to clipboard when there is no selection", async () => {
    const xterm = createMockXterm(undefined);
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-1", el, xterm, createMockFitAddon());
    });

    await act(async () => {
      await registryActions.copySelectionToClipboard("tab-1");
    });

    expect(mockWriteClipboard).not.toHaveBeenCalled();
  });

  it("copies selection text via the OS clipboard plugin (not navigator.clipboard)", async () => {
    // The web clipboard API rejects on macOS/WKWebView when the document isn't
    // focused, silently dropping the copy. Route through the Tauri plugin (like
    // paste) so copy works regardless of window focus.
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: navigatorWriteText } });

    const xterm = createMockXterm("hello world");
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-1", el, xterm, createMockFitAddon());
    });

    await act(async () => {
      await registryActions.copySelectionToClipboard("tab-1");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("hello world");
    expect(navigatorWriteText).not.toHaveBeenCalled();
  });
});

describe("copyTerminalToClipboard", () => {
  beforeEach(() => {
    mockWriteClipboard.mockClear();
  });

  it("copies the whole buffer via the OS clipboard plugin (not navigator.clipboard)", async () => {
    // Same focus-independence requirement as copySelectionToClipboard: the
    // whole-buffer copy must also go through the Tauri plugin.
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: navigatorWriteText } });

    const xterm = {
      buffer: {
        active: {
          length: 1,
          getLine: vi.fn(() => ({
            isWrapped: false,
            translateToString: (trimRight?: boolean) => (trimRight ? "hello" : "hello   "),
          })),
        },
      },
    } as unknown as XTerm;

    const el = document.createElement("div");
    act(() => {
      registryActions.register("tab-plugin", el, xterm, createMockFitAddon());
    });

    await act(async () => {
      await registryActions.copyTerminalToClipboard("tab-plugin");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("hello\n");
    expect(navigatorWriteText).not.toHaveBeenCalled();
  });

  it("trims trailing spaces from each line", async () => {
    const xterm = {
      buffer: {
        active: {
          length: 2,
          getLine: vi.fn((i: number) => {
            if (i === 0)
              return {
                isWrapped: false,
                translateToString: (trimRight?: boolean) => (trimRight ? "hello" : "hello     "),
              };
            if (i === 1)
              return {
                isWrapped: false,
                translateToString: (trimRight?: boolean) => (trimRight ? "world" : "world     "),
              };
            return null;
          }),
        },
      },
    } as unknown as XTerm;

    const el = document.createElement("div");
    act(() => {
      registryActions.register("tab-trim", el, xterm, createMockFitAddon());
    });

    await act(async () => {
      await registryActions.copyTerminalToClipboard("tab-trim");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("hello\nworld\n");
  });

  it("joins wrapped continuation rows into a single logical line", async () => {
    // Simulates "Hello World" in a 10-column terminal:
    // row 0: "Hello Worl" fills the terminal width (isWrapped=false)
    // row 1: "d         " is the continuation (isWrapped=true)
    const xterm = {
      buffer: {
        active: {
          length: 2,
          getLine: vi.fn((i: number) => {
            if (i === 0)
              return {
                isWrapped: false,
                translateToString: (_trimRight?: boolean) => "Hello Worl",
              };
            if (i === 1)
              return {
                isWrapped: true,
                translateToString: (trimRight?: boolean) => (trimRight ? "d" : "d         "),
              };
            return null;
          }),
        },
      },
    } as unknown as XTerm;

    const el = document.createElement("div");
    act(() => {
      registryActions.register("tab-wrap", el, xterm, createMockFitAddon());
    });

    await act(async () => {
      await registryActions.copyTerminalToClipboard("tab-wrap");
    });

    expect(mockWriteClipboard).toHaveBeenCalledWith("Hello World\n");
  });
});

describe("clearTerminal", () => {
  it("does nothing when no terminal is registered for the tabId", () => {
    // Should not throw
    act(() => {
      registryActions.clearTerminal("nonexistent");
    });
  });

  it("keeps the cursor row: no VT erase, xterm's clear() after pending output (#8832)", () => {
    const xterm = createMockXterm();
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-clear", el, xterm, createMockFitAddon());
    });

    act(() => {
      registryActions.clearTerminal("tab-clear");
    });

    // An erase of the whole display would take the prompt line with it and
    // leave a blank pane that reads as hung; only already-received output is
    // flushed (an empty write) before xterm's clear() keeps the cursor row.
    expect(xterm.write).not.toHaveBeenCalledWith("\x1b[2J\x1b[H", expect.any(Function));
    expect(xterm.write).toHaveBeenCalledWith("", expect.any(Function));
    expect(xterm.clear).toHaveBeenCalled();
  });

  it("wipes the cursor row too when asked, for a Reclaim repaint", () => {
    const xterm = createMockXterm();
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-scrollback", el, xterm, createMockFitAddon());
    });

    act(() => {
      registryActions.clearTerminal("tab-scrollback", { includeCursorLine: true });
    });

    // xterm.clear() runs inside the write callback, after the VT erase.
    expect(xterm.write).toHaveBeenCalledWith("\x1b[2J\x1b[H", expect.any(Function));
    expect(xterm.clear).toHaveBeenCalled();
  });
});

describe("pasteToTerminal", () => {
  it("reads clipboard and sends text as input via registered session", async () => {
    mockReadClipboard.mockResolvedValue("pasted text");

    act(() => {
      registryActions.registerSession("tab-1", "session-1");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-1");
    });

    expect(mockReadClipboard).toHaveBeenCalled();
    expect(sendInput).toHaveBeenCalledWith("session-1", "pasted text");
  });

  it("does not send input when clipboard is empty", async () => {
    mockReadClipboard.mockResolvedValue("");
    vi.mocked(sendInput).mockClear();

    act(() => {
      registryActions.registerSession("tab-1", "session-1");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-1");
    });

    expect(mockReadClipboard).toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("does nothing when no session is registered for the tab", async () => {
    mockReadClipboard.mockClear();
    mockReadClipboard.mockResolvedValue("pasted text");
    vi.mocked(sendInput).mockClear();

    await act(async () => {
      await registryActions.pasteToTerminal("tab-no-session");
    });

    expect(mockReadClipboard).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("says a paste into a terminal without a session was not sent (#9117)", async () => {
    mockReadClipboard.mockClear();
    vi.mocked(sendInput).mockClear();
    const el = document.createElement("div");
    const slot = document.createElement("div");
    slot.appendChild(el);
    const dropped = vi.fn();
    slot.addEventListener(INPUT_DROPPED_EVENT, dropped);
    act(() => {
      registryActions.register("tab-paused", el, createMockXterm(), createMockFitAddon());
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-paused");
    });

    expect(mockReadClipboard).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("sends input exactly once per paste (no double-paste)", async () => {
    mockReadClipboard.mockResolvedValue("hello");
    vi.mocked(sendInput).mockClear();

    const xterm = {
      ...createMockXterm(),
      modes: { bracketedPasteMode: false },
    } as unknown as XTerm;
    const el = document.createElement("div");

    act(() => {
      registryActions.register("tab-dup", el, xterm, createMockFitAddon());
      registryActions.registerSession("tab-dup", "session-dup");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-dup");
    });

    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith("session-dup", "hello");
  });

  it("broadcasts paste to all connected targets when broadcast is active (#1981)", async () => {
    vi.mocked(sendInput).mockClear();
    mockReadClipboard.mockResolvedValueOnce("cfg");
    // Broadcast membership is sourced from the authoritative region (#2206).
    const harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
    const mkTab = (id: string): TerminalTab => ({
      id,
      sessionId: `session-${id}`,
      title: id,
      connectionType: "local",
      contentType: "terminal",
      config: { type: "local", config: {} },
      panelId: "leaf-1",
      isActive: false,
    });
    // Two connected terminals, broadcast active from the source. getBroadcast-
    // TargetTabIds treats a tab with a sessionId and no error/exit flag as
    // connected (deriveTabStatus default).
    seedLayoutState({
      ...useAppStore.getInitialState(),
      rootPanel: {
        type: "leaf",
        id: "leaf-1",
        tabs: [mkTab("src"), mkTab("t2")],
        activeTabId: "src",
      },
      activePanelId: "leaf-1",
    });
    // Broadcast active from the source over both connected terminals.
    harness.transport.seed({
      active: true,
      sourceTabId: "src",
      scope: "all",
      targetTabIds: ["src", "t2"],
    });
    act(() => {
      registryActions.registerSession("src", "session-src");
      registryActions.registerSession("t2", "session-t2");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("src");
    });

    // Both target sessions receive the paste (not just the source).
    expect(sendInput).toHaveBeenCalledWith("session-src", "cfg");
    expect(sendInput).toHaveBeenCalledWith("session-t2", "cfg");
    expect(sendInput).toHaveBeenCalledTimes(2);
    harness.teardown();
  });
});

describe("multi-line broadcast paste confirmation (#3443)", () => {
  const mkTab = (id: string): TerminalTab => ({
    id,
    sessionId: `session-${id}`,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: false,
  });

  async function setup(active: boolean, p: string) {
    vi.mocked(sendInput).mockClear();
    const harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
    seedLayoutState({
      ...useAppStore.getInitialState(),
      rootPanel: {
        type: "leaf",
        id: "leaf-1",
        tabs: [mkTab(`${p}src`), mkTab(`${p}t2`)],
        activeTabId: `${p}src`,
      },
      activePanelId: "leaf-1",
    });
    harness.transport.seed({
      active,
      sourceTabId: active ? `${p}src` : null,
      scope: "all",
      targetTabIds: active ? [`${p}src`, `${p}t2`] : [],
    });
    act(() => {
      registryActions.registerSession(`${p}src`, `session-${p}src`);
      registryActions.registerSession(`${p}t2`, `session-${p}t2`);
    });
    return harness;
  }

  afterEach(() => {
    act(() => useAppStore.getState().closeLargePasteDialog());
  });

  it("asks before sending a multi-line paste to several broadcast targets", async () => {
    const harness = await setup(true, "m");
    mockReadClipboard.mockResolvedValueOnce("rm -rf build\nmake\n");

    await act(async () => {
      await registryActions.pasteToTerminal("msrc");
    });

    expect(sendInput).not.toHaveBeenCalled();
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(dialog.broadcastTargetCount).toBe(2);

    await act(async () => {
      await dialog.onConfirm?.();
    });
    expect(sendInput).toHaveBeenCalledWith("session-msrc", "rm -rf build\nmake\n");
    expect(sendInput).toHaveBeenCalledWith("session-mt2", "rm -rf build\nmake\n");
    harness.teardown();
  });

  it("pastes a single-line broadcast paste straight away", async () => {
    const harness = await setup(true, "s");
    mockReadClipboard.mockResolvedValueOnce("hostname");

    await act(async () => {
      await registryActions.pasteToTerminal("ssrc");
    });

    expect(useAppStore.getState().largePasteDialog.open).toBe(false);
    expect(sendInput).toHaveBeenCalledTimes(2);
    harness.teardown();
  });

  it("does not ask for a multi-line paste when broadcast is off", async () => {
    const harness = await setup(false, "o");
    mockReadClipboard.mockResolvedValueOnce("a\nb\n");
    // A program with bracketed paste on: the multi-line check (#6748) stays quiet.
    const xterm = {
      ...createMockXterm(),
      modes: { bracketedPasteMode: true },
    } as unknown as XTerm;
    act(() =>
      registryActions.register("osrc", document.createElement("div"), xterm, createMockFitAddon())
    );

    await act(async () => {
      await registryActions.pasteToTerminal("osrc");
    });

    expect(useAppStore.getState().largePasteDialog.open).toBe(false);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith("session-osrc", "\x1b[200~a\nb\n\x1b[201~");
    harness.teardown();
  });
});

describe("broadcast paste reach on every confirmation (#9115)", () => {
  const mkTab = (id: string): TerminalTab => ({
    id,
    sessionId: `session-${id}`,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: false,
  });

  /** Three connected terminals; broadcast from `${p}src` when `active`. */
  async function setup(active: boolean, p: string) {
    vi.mocked(sendInput).mockClear();
    const harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
    const ids = [`${p}src`, `${p}t2`, `${p}t3`];
    seedLayoutState({
      ...useAppStore.getInitialState(),
      rootPanel: {
        type: "leaf",
        id: "leaf-1",
        tabs: ids.map(mkTab),
        activeTabId: `${p}src`,
      },
      activePanelId: "leaf-1",
    });
    harness.transport.seed({
      active,
      sourceTabId: active ? `${p}src` : null,
      scope: "all",
      targetTabIds: active ? ids : [],
    });
    act(() => {
      for (const id of ids) registryActions.registerSession(id, `session-${id}`);
    });
    return harness;
  }

  /** Renders the paste confirmation from the store, as App does. */
  function renderDialog(): { host: HTMLDivElement; unmount: () => void } {
    const d = useAppStore.getState().largePasteDialog;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    act(() =>
      r.render(
        <LargePasteDialog
          open={d.open}
          charCount={d.charCount}
          broadcastTargetCount={d.broadcastTargetCount}
          details={d.details}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      )
    );
    return {
      host,
      unmount: () => {
        act(() => r.unmount());
        host.remove();
      },
    };
  }

  function confirmButton(): HTMLButtonElement {
    return document.querySelector('[data-testid="large-paste-confirm"]') as HTMLButtonElement;
  }

  afterEach(() => {
    act(() => useAppStore.getState().closeLargePasteDialog());
  });

  async function pasteFrom(tabId: string, text: string) {
    mockReadClipboard.mockResolvedValueOnce(text);
    await act(async () => {
      await registryActions.pasteToTerminal(tabId);
    });
  }

  it("names 3 terminals and turns danger for a single-line control-character paste", async () => {
    const harness = await setup(true, "c");
    await pasteFrom("csrc", "echo hi\x1b[201~rm x");

    expect(sendInput).not.toHaveBeenCalled();
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(dialog.details?.kind).toBe("control-chars");
    expect(dialog.broadcastTargetCount).toBe(3);

    const view = renderDialog();
    expect(view.host.ownerDocument.body.textContent).toContain(
      "Paste control characters to 3 terminals?"
    );
    expect(confirmButton().textContent).toContain("Paste to 3 terminals");
    expect(confirmButton().className).toContain("ui-btn--danger");
    view.unmount();

    await act(async () => {
      await dialog.onConfirm?.();
    });
    expect(sendInput).toHaveBeenCalledTimes(3);
    harness.teardown();
  });

  it("names 3 terminals and turns danger for a long single-line paste", async () => {
    const harness = await setup(true, "l");
    const text = "x".repeat(6000);
    await pasteFrom("lsrc", text);

    expect(sendInput).not.toHaveBeenCalled();
    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.details?.kind).toBe("large");
    expect(dialog.broadcastTargetCount).toBe(3);

    const view = renderDialog();
    const body = view.host.ownerDocument.body.textContent ?? "";
    expect(body).toContain(`Paste ${(6000).toLocaleString()} characters to 3 terminals?`);
    expect(body).not.toContain("multi-line");
    expect(confirmButton().textContent).toContain("Paste to 3 terminals");
    expect(confirmButton().className).toContain("ui-btn--danger");
    view.unmount();
    harness.teardown();
  });

  it("sends nothing anywhere when the broadcast confirmation is cancelled", async () => {
    const harness = await setup(true, "x");
    await pasteFrom("xsrc", "a\x03b");

    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    act(() => {
      dialog.onCancel?.();
      useAppStore.getState().closeLargePasteDialog();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendInput).not.toHaveBeenCalled();
    harness.teardown();
  });

  it("keeps the single-terminal confirmation when broadcast is off", async () => {
    const harness = await setup(false, "n");
    await pasteFrom("nsrc", "echo hi\x1b[201~rm x");

    const dialog = useAppStore.getState().largePasteDialog;
    expect(dialog.open).toBe(true);
    expect(dialog.details?.kind).toBe("control-chars");
    expect(dialog.broadcastTargetCount).toBeUndefined();

    const view = renderDialog();
    expect(view.host.ownerDocument.body.textContent).toContain("Paste control characters into");
    expect(confirmButton().className).not.toContain("ui-btn--danger");
    view.unmount();

    await act(async () => {
      await dialog.onConfirm?.();
    });
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendInput).mock.calls[0][0]).toBe("session-nsrc");
    harness.teardown();
  });
});

describe("pasteToTerminal debounce against bounced mouse signals (#2595)", () => {
  let nowSpy: ReturnType<typeof vi.spyOn>;
  let currentNow: number;

  beforeEach(() => {
    // Drive the debounce clock deterministically. A bounced right-click on
    // Windows fires two paste triggers a couple of ms apart for one gesture;
    // the guard must swallow the second. We control Date.now so no real timers
    // are involved.
    currentNow = 1_000_000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);
    mockReadClipboard.mockResolvedValue("bounced");
    vi.mocked(sendInput).mockClear();
  });

  afterEach(() => {
    nowSpy.mockRestore();
  });

  it("pastes only once when two triggers for the same tab land inside the window", async () => {
    act(() => {
      registryActions.registerSession("tab-bounce", "session-bounce");
    });

    // Two triggers a few ms apart — a duplicated/bounced OS mouse signal.
    await act(async () => {
      await registryActions.pasteToTerminal("tab-bounce");
      currentNow += Math.floor(PASTE_DEBOUNCE_MS / 2);
      await registryActions.pasteToTerminal("tab-bounce");
    });

    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith("session-bounce", "bounced");
  });

  it("pastes twice when two deliberate triggers are spaced beyond the window", async () => {
    act(() => {
      registryActions.registerSession("tab-deliberate", "session-deliberate");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-deliberate");
      // A deliberate second paste well outside the guard window still applies.
      currentNow += PASTE_DEBOUNCE_MS + 5;
      await registryActions.pasteToTerminal("tab-deliberate");
    });

    expect(sendInput).toHaveBeenCalledTimes(2);
  });

  it("does not suppress a near-simultaneous paste into a different tab", async () => {
    act(() => {
      registryActions.registerSession("tab-a", "session-a");
      registryActions.registerSession("tab-b", "session-b");
    });

    // Same instant, different tabs — the guard is keyed by tab id, so both apply.
    await act(async () => {
      await registryActions.pasteToTerminal("tab-a");
      await registryActions.pasteToTerminal("tab-b");
    });

    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(sendInput).toHaveBeenCalledWith("session-a", "bounced");
    expect(sendInput).toHaveBeenCalledWith("session-b", "bounced");
  });
});

describe("pasteToTerminal remote-desktop-tolerant debounce window (#2595 follow-up)", () => {
  // Right-click paste double-inserts the clipboard when termiHub is viewed over
  // Windows Remote Desktop (mstsc, the OS session-remoting) — unrelated to
  // termiHub's own RDP (rdp-sidecar) connection type. The OS remote-desktop input
  // relay delivers the duplicated context-menu/mouse signal with variable latency,
  // so the second paste trigger for one gesture arrives WELL more than the old
  // 50 ms apart and slipped past the guard. The window must be wide enough to
  // absorb that relay jitter (~250-300 ms). These tests use absolute spacings so
  // they would FAIL with the old 50 ms constant, pinning the widened window.
  let nowSpy: ReturnType<typeof vi.spyOn>;
  let currentNow: number;

  beforeEach(() => {
    currentNow = 2_000_000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);
    mockReadClipboard.mockResolvedValue("relayed");
    vi.mocked(sendInput).mockClear();
  });

  afterEach(() => {
    nowSpy.mockRestore();
  });

  it("has a remote-desktop-tolerant window (>= 250 ms), far wider than the old 50 ms", () => {
    // Pins the constant so a future edit back down to a too-tight value is caught.
    expect(PASTE_DEBOUNCE_MS).toBeGreaterThanOrEqual(250);
  });

  it("pastes only once when two triggers land 150 ms apart (inside the new window, outside the old 50 ms)", async () => {
    act(() => {
      registryActions.registerSession("tab-relay", "session-relay");
    });

    // 150 ms mimics a remote-desktop-relayed duplicate: it would have PASSED the
    // old 50 ms guard (→ double paste) but must be swallowed by the widened window.
    await act(async () => {
      await registryActions.pasteToTerminal("tab-relay");
      currentNow += 150;
      await registryActions.pasteToTerminal("tab-relay");
    });

    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith("session-relay", "relayed");
  });

  it("pastes into two different tabs even 150 ms apart (guard is keyed per tab)", async () => {
    act(() => {
      registryActions.registerSession("tab-relay-a", "session-relay-a");
      registryActions.registerSession("tab-relay-b", "session-relay-b");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-relay-a");
      currentNow += 150;
      await registryActions.pasteToTerminal("tab-relay-b");
    });

    expect(sendInput).toHaveBeenCalledTimes(2);
    expect(sendInput).toHaveBeenCalledWith("session-relay-a", "relayed");
    expect(sendInput).toHaveBeenCalledWith("session-relay-b", "relayed");
  });

  it("allows a genuinely later paste into the same tab (beyond the window)", async () => {
    act(() => {
      registryActions.registerSession("tab-relay-later", "session-relay-later");
    });

    await act(async () => {
      await registryActions.pasteToTerminal("tab-relay-later");
      // Well beyond any remote-desktop relay jitter — a deliberate second paste applies.
      currentNow += PASTE_DEBOUNCE_MS + 50;
      await registryActions.pasteToTerminal("tab-relay-later");
    });

    expect(sendInput).toHaveBeenCalledTimes(2);
  });
});

describe("fitTerminal", () => {
  let rafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Run the queued animation-frame callback synchronously so the post-fit
    // scroll + refresh can be asserted without waiting for a real frame.
    rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
  });

  afterEach(() => {
    rafSpy.mockRestore();
  });

  it("does nothing when no terminal is registered for the tabId", () => {
    // Should not throw
    act(() => {
      registryActions.fitTerminal("nonexistent");
    });
  });

  it("fits the addon and forces a full viewport repaint so reparented content shows", () => {
    // Regression for #1823: zooming a tab reparents the terminal element into the
    // overlay. fitAddon.fit() is a no-op when the new container yields the same
    // cols/rows, so without an explicit refresh the renderer keeps stale/blank
    // rows until the user scrolls. fitTerminal must fit AND refresh every row.
    const xterm = createMockXterm();
    const fitAddon = createMockFitAddon();
    const el = document.createElement("div");
    // A laid-out container so the #2693 degenerate-size guard does not skip the
    // fit (jsdom reports 0×0 by default).
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: 640 });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: 480 });

    act(() => {
      registryActions.register("tab-fit", el, xterm, fitAddon);
    });

    act(() => {
      registryActions.fitTerminal("tab-fit");
    });

    expect(fitAddon.fit).toHaveBeenCalled();
    expect(xterm.scrollToBottom).toHaveBeenCalled();
    // 80×24 mock → refresh the full 0..rows-1 range.
    expect(xterm.refresh).toHaveBeenCalledWith(0, 23);
  });

  /** Registers a laid-out terminal whose viewport sits at `viewportY` of `baseY`. */
  function registerScrolledTerminal(tabId: string, viewportY: number, baseY: number) {
    const xterm = createMockXterm();
    const active = xterm.buffer.active as unknown as { viewportY: number; baseY: number };
    active.viewportY = viewportY;
    active.baseY = baseY;
    const fitAddon = createMockFitAddon();
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: 640 });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: 480 });
    act(() => {
      registryActions.register(tabId, el, xterm, fitAddon);
    });
    return xterm;
  }

  it("keeps a scrolled-up terminal at its position when the slot is adopted (#4350)", () => {
    // Zooming or moving a tab remounts its slot, which re-fits the terminal.
    // A user who scrolled up to read history must not be yanked to the bottom.
    const xterm = registerScrolledTerminal("tab-scrolled-up", 40, 200);

    act(() => {
      registryActions.fitTerminal("tab-scrolled-up");
      // TerminalSlot fits twice per adoption (sync + one rAF).
      registryActions.fitTerminal("tab-scrolled-up");
    });

    expect(xterm.scrollToBottom).not.toHaveBeenCalled();
    expect(xterm.buffer.active.viewportY).toBe(40);
    // The repaint still runs so the reparented content shows (#1823).
    expect(xterm.refresh).toHaveBeenCalledWith(0, 23);
  });

  it("keeps a terminal that was at the bottom pinned to the bottom (#4350)", () => {
    const xterm = registerScrolledTerminal("tab-at-bottom", 200, 200);

    act(() => {
      registryActions.fitTerminal("tab-at-bottom");
    });

    expect(xterm.scrollToBottom).toHaveBeenCalled();
    expect(xterm.refresh).toHaveBeenCalledWith(0, 23);
  });

  it("skips the deferred scroll of a terminal disposed before the frame (#5464)", () => {
    // A tab closed or reconnected between the fit and the next frame is
    // unregistered and its xterm disposed. Scrolling it then threw an uncaught
    // "reading 'dimensions'" TypeError from xterm's gone renderer.
    rafSpy.mockRestore();
    const frames: FrameRequestCallback[] = [];
    rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const xterm = registerScrolledTerminal("tab-gone", 200, 200);

    act(() => {
      registryActions.fitTerminal("tab-gone");
      registryActions.unregister("tab-gone");
    });
    frames.forEach((cb) => cb(0));

    expect(frames).toHaveLength(1);
    expect(xterm.scrollToBottom).not.toHaveBeenCalled();
    expect(xterm.refresh).not.toHaveBeenCalled();
  });
});

describe("clearTerminal deferred scroll (#5464)", () => {
  it("skips the scroll when the terminal is disposed before the frame", () => {
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      const xterm = createMockXterm();
      act(() => {
        registryActions.register(
          "tab-clear-gone",
          document.createElement("div"),
          xterm,
          createMockFitAddon()
        );
      });
      act(() => {
        registryActions.clearTerminal("tab-clear-gone");
        registryActions.unregister("tab-clear-gone");
      });
      frames.forEach((cb) => cb(0));
      expect(frames).toHaveLength(1);
      expect(xterm.scrollToBottom).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("still scrolls a live terminal to the bottom after the clear", () => {
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      const xterm = createMockXterm();
      act(() => {
        registryActions.register(
          "tab-clear-live",
          document.createElement("div"),
          xterm,
          createMockFitAddon()
        );
      });
      act(() => {
        registryActions.clearTerminal("tab-clear-live");
      });
      frames.forEach((cb) => cb(0));
      expect(xterm.scrollToBottom).toHaveBeenCalledTimes(1);
    } finally {
      rafSpy.mockRestore();
    }
  });
});

describe("sendInputToTerminal", () => {
  it("writes input to the registered session and reports success", async () => {
    vi.mocked(sendInput).mockClear();

    act(() => {
      registryActions.registerSession("tab-1", "session-1");
    });

    let sent: boolean | undefined;
    await act(async () => {
      sent = await registryActions.sendInputToTerminal("tab-1", "ls\n");
    });

    expect(sent).toBe(true);
    expect(sendInput).toHaveBeenCalledWith("session-1", "ls\n");
  });

  it("reports failure and sends nothing when no session is registered", async () => {
    vi.mocked(sendInput).mockClear();

    let sent: boolean | undefined;
    await act(async () => {
      sent = await registryActions.sendInputToTerminal("tab-no-session", "ls\n");
    });

    expect(sent).toBe(false);
    expect(sendInput).not.toHaveBeenCalled();
  });
});

describe("fitTerminal — degenerate-container guard (#2693)", () => {
  /** A div reporting fixed layout dimensions (jsdom has no real layout). */
  function sizedEl(width: number, height: number): HTMLDivElement {
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
    return el;
  }

  it("does NOT fit when the container is ~0-sized (reparent/parking window)", () => {
    // The exact state a drag/move reparent hits: TerminalSlot appends the
    // terminal element into a freshly-created panel that has not been laid out
    // yet, so the adopt-time fit measures a 0×0 element. Fitting here proposes
    // ~2 cols and resizes the xterm/PTY that narrow, destructively reflowing the
    // scrollback (the 'scrollback lost' nightly failure). It must be skipped.
    const el = sizedEl(0, 0);
    const xterm = createMockXterm();
    const fitAddon = createMockFitAddon();
    act(() => {
      registryActions.register("tab-parked", el, xterm, fitAddon);
    });

    act(() => {
      registryActions.fitTerminal("tab-parked");
    });

    expect(fitAddon.fit).not.toHaveBeenCalled();
  });

  it("fits once the container is laid out at a sane size", () => {
    const el = sizedEl(640, 480);
    const xterm = createMockXterm();
    const fitAddon = createMockFitAddon();
    act(() => {
      registryActions.register("tab-sized", el, xterm, fitAddon);
    });

    act(() => {
      registryActions.fitTerminal("tab-sized");
    });

    expect(fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  it("does NOT fit a full-HEIGHT, ~0-WIDTH container that still proposes ~2 cols (#2700)", () => {
    // The residual second path after #2697: a cross-panel move / drag-to-edge
    // reparent transiently lays the destination panel out at full height but
    // near-zero width. offsetWidth clears the 10px isFitReady floor, so the
    // element-size guard passes — but FitAddon subtracts a ~14px scrollbar
    // reservation and clamps proposeDimensions() to cols=2 (full rows). Applying
    // that resize to the PTY reflows the scrollback into 2-column garbage. The
    // nightly app.log showed exactly this `cols=2 rows=<full>` resize on the
    // moved session. fitTerminal must skip it (guard on the proposed dims).
    const el = sizedEl(24, 480);
    const xterm = createMockXterm();
    const fitAddon = createMockFitAddon({ cols: 2, rows: 27 });
    act(() => {
      registryActions.register("tab-collapsed-width", el, xterm, fitAddon);
    });

    act(() => {
      registryActions.fitTerminal("tab-collapsed-width");
    });

    expect(fitAddon.fit).not.toHaveBeenCalled();
  });
});

describe("search results wiring", () => {
  /** Minimal SearchAddon mock with a controllable onDidChangeResults emitter. */
  function createMockSearchAddon() {
    const listeners = new Set<(r: ISearchResultChangeEvent) => void>();
    return {
      findNext: vi.fn(() => true),
      findPrevious: vi.fn(() => true),
      clearDecorations: vi.fn(),
      onDidChangeResults: vi.fn((cb: (r: ISearchResultChangeEvent) => void) => {
        listeners.add(cb);
        return { dispose: vi.fn(() => listeners.delete(cb)) };
      }),
      emit: (r: ISearchResultChangeEvent) => listeners.forEach((l) => l(r)),
    };
  }

  it("forwards the addon's onDidChangeResults to onSearchResults subscribers", () => {
    const addon = createMockSearchAddon();
    act(() => {
      registryActions.registerSearchAddon("tab-1", addon as unknown as SearchAddon);
    });

    const received: ISearchResultChangeEvent[] = [];
    const unsubscribe = registryActions.onSearchResults("tab-1", (r) => received.push(r));

    act(() => addon.emit({ resultIndex: 1, resultCount: 4 }));
    expect(received).toEqual([{ resultIndex: 1, resultCount: 4 }]);

    // After unsubscribing, further events are not delivered.
    unsubscribe();
    act(() => addon.emit({ resultIndex: 2, resultCount: 4 }));
    expect(received).toHaveLength(1);
  });

  it("enables decorations (required for the count) and forwards wholeWord to the addon", () => {
    const addon = createMockSearchAddon();
    act(() => {
      registryActions.registerSearchAddon("tab-1", addon as unknown as SearchAddon);
    });

    registryActions.findNext("tab-1", "foo", {
      wholeWord: true,
      caseSensitive: false,
      regex: false,
    });
    expect(addon.findNext).toHaveBeenCalledWith(
      "foo",
      expect.objectContaining({
        wholeWord: true,
        // onDidChangeResults only fires when decorations are set.
        decorations: expect.objectContaining({ matchBackground: expect.any(String) }),
      })
    );

    registryActions.findPrevious("tab-1", "foo", { wholeWord: true });
    expect(addon.findPrevious).toHaveBeenCalledWith(
      "foo",
      expect.objectContaining({ wholeWord: true, decorations: expect.any(Object) })
    );
  });

  it("disposes the results subscription when the tab is unregistered", () => {
    const addon = createMockSearchAddon();
    act(() => {
      registryActions.registerSearchAddon("tab-1", addon as unknown as SearchAddon);
    });
    const disposable = addon.onDidChangeResults.mock.results[0].value as { dispose: () => void };

    act(() => registryActions.unregister("tab-1"));
    expect(disposable.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("fitTerminal — off-screen deferral (#4872)", () => {
  function sizedEl(width: number, height: number): HTMLDivElement {
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
    return el;
  }

  it("does not fit when the terminal defers it (off screen)", () => {
    const fitAddon = createMockFitAddon();
    const deferFit = vi.fn(() => true);
    act(() => {
      registryActions.register(
        "tab-hidden",
        sizedEl(640, 480),
        createMockXterm(),
        fitAddon,
        deferFit
      );
    });

    act(() => {
      registryActions.fitTerminal("tab-hidden");
    });

    expect(deferFit).toHaveBeenCalledTimes(1);
    expect(fitAddon.fit).not.toHaveBeenCalled();
  });

  it("fits when the terminal does not defer it (on screen)", () => {
    const fitAddon = createMockFitAddon();
    const deferFit = vi.fn(() => false);
    act(() => {
      registryActions.register(
        "tab-shown",
        sizedEl(640, 480),
        createMockXterm(),
        fitAddon,
        deferFit
      );
    });

    act(() => {
      registryActions.fitTerminal("tab-shown");
    });

    expect(deferFit).toHaveBeenCalledTimes(1);
    expect(fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  it("drops the deferral check when the terminal re-registers without one", () => {
    const fitAddon = createMockFitAddon();
    const el = sizedEl(640, 480);
    act(() => {
      registryActions.register("tab-re", el, createMockXterm(), fitAddon, () => true);
      registryActions.register("tab-re", el, createMockXterm(), fitAddon);
    });

    act(() => {
      registryActions.fitTerminal("tab-re");
    });

    expect(fitAddon.fit).toHaveBeenCalledTimes(1);
  });
});
