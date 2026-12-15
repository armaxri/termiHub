import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { DEFAULT_WEBGL_CONTEXT_CAPACITY } from "./webglRenderer";

// Regression tests for #2078: the WebGL renderer (@xterm/addon-webgl) is the
// GPU-accelerated path for xterm. It must degrade to the DOM renderer on any
// failure — a blank/garbled terminal is app-breaking — so these lock in that:
//   1. the WebGL addon is loaded when it can be created,
//   2. a runtime context loss disposes the addon (xterm reverts to DOM),
//   3. a failed initialization is swallowed and the terminal still mounts and
//      renders through the DOM path.

// Shared state reachable from the hoisted vi.mock factories below.
const h = vi.hoisted(() => {
  const loadedAddons: unknown[] = [];
  const webglInstances: Array<{
    dispose: ReturnType<typeof vi.fn>;
    triggerContextLoss: () => void;
  }> = [];
  const fitInstances: Array<{ fit: ReturnType<typeof vi.fn> }> = [];
  const state = { webglConstructThrows: false };
  return { loadedAddons, webglInstances, fitInstances, state };
});

const mockRefresh = vi.fn();
let capturedWriteCallback: (() => void) | null = null;

// Extends the shared MockXTerm, overriding only what this suite drives: loadAddon
// records loaded addons, write captures its callback, refresh is the asserted
// spy, and the buffer is seeded scrolled-to-bottom (viewportY === baseY).
vi.mock("@xterm/xterm", async () => {
  const { MockXTerm } = await import("@/test/mockXterm");
  class WebglXTerm extends MockXTerm {
    loadAddon = vi.fn((addon: unknown) => {
      h.loadedAddons.push(addon);
    });
    write = vi.fn((_data: unknown, cb?: () => void) => {
      capturedWriteCallback = cb ?? null;
    });
    refresh = mockRefresh;
    buffer = { active: { viewportY: 100, baseY: 100, length: 1, getLine: vi.fn() } };
  }
  return { Terminal: WebglXTerm };
});

vi.mock("@xterm/addon-webgl", () => {
  class MockWebglAddon {
    dispose = vi.fn();
    private lossCb: (() => void) | null = null;
    onContextLoss = vi.fn((cb: () => void) => {
      this.lossCb = cb;
    });
    triggerContextLoss() {
      this.lossCb?.();
    }
    constructor() {
      if (h.state.webglConstructThrows) {
        throw new Error("WebGL2 context unavailable");
      }
      h.webglInstances.push(this);
    }
  }
  return { WebglAddon: MockWebglAddon };
});

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
    dispose = vi.fn();
    constructor() {
      h.fitInstances.push(this);
    }
  }
  return { FitAddon: MockFitAddon };
});

vi.mock("@xterm/addon-unicode11", () => {
  class MockUnicode11Addon {
    dispose = vi.fn();
  }
  return { Unicode11Addon: MockUnicode11Addon };
});

// Never hold output for the inline-image addon here. Its lazy load is a real
// dynamic import that fake timers cannot drive: on a slow runner the first test
// writes before it resolves, and the held flush waits on a fake timer forever.
vi.mock("./inlineImages", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  shouldHoldOutputForInlineImages: () => false,
}));

vi.mock("@xterm/addon-search", () => {
  class MockSearchAddon {
    onDidChangeResults = vi.fn(() => ({ dispose: vi.fn() }));
    dispose = vi.fn();
  }
  return { SearchAddon: MockSearchAddon };
});

vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/api", () => ({
  createTerminal: vi.fn().mockResolvedValue("session-1"),
  sendInput: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminal: vi.fn().mockResolvedValue(undefined),
}));

let outputCallback: ((data: Uint8Array) => void) | null = null;

vi.mock("@/services/events", () => ({
  terminalDispatcher: {
    init: vi.fn().mockResolvedValue(undefined),
    subscribeOutput: vi.fn((_id: string, cb: (data: Uint8Array) => void) => {
      outputCallback = cb;
      return vi.fn();
    }),
    subscribeExit: vi.fn(() => vi.fn()),
  },
}));

vi.mock("@/services/keybindings", () => ({
  processKeyEvent: vi.fn(() => null),
  isAppShortcut: vi.fn(() => false),
  isChordPending: vi.fn(() => false),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
}));

globalThis.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

let rafCallbacks: Array<() => void> = [];
const originalRAF = globalThis.requestAnimationFrame;
const originalCAF = globalThis.cancelAnimationFrame;

function flushRaf() {
  const cbs = [...rafCallbacks];
  rafCallbacks = [];
  cbs.forEach((cb) => cb());
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  rafCallbacks = [];
  let rafId = 0;
  globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    const id = ++rafId;
    rafCallbacks.push(() => cb(0));
    return id;
  });
  globalThis.cancelAnimationFrame = vi.fn();

  h.loadedAddons.length = 0;
  h.webglInstances.length = 0;
  h.fitInstances.length = 0;
  h.state.webglConstructThrows = false;
  mockRefresh.mockClear();
  capturedWriteCallback = null;
  outputCallback = null;

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.requestAnimationFrame = originalRAF;
  globalThis.cancelAnimationFrame = originalCAF;
  vi.useRealTimers();
});

// Stable across renders: a fresh config object would re-run the xterm creation
// effect on every re-render and mask the visibility-driven lease under test.
const LOCAL_CONFIG = { type: "local" as const, config: {} };

function renderTerminal(isVisible = true) {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={isVisible} />
      </TerminalPortalProvider>
    );
  });
}

function rendererOf(tabId = "tab-1") {
  return document
    .querySelector(`[data-testid="terminal-renderer-${tabId}"]`)
    ?.getAttribute("data-terminal-renderer");
}

const liveWebglCount = () =>
  h.webglInstances.filter((w) => w.dispose.mock.calls.length === 0).length;

// Drive one output chunk through the flush pipeline: output event → flushOutput
// RAF → xterm.write → afterWrite → repaint RAF. Mirrors the real ordering so the
// per-flush full-viewport refresh (#1849) fires exactly as it would in the app.
async function pushOutputAndFlush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  if (outputCallback) {
    act(() => outputCallback!(new Uint8Array([65, 66, 67])));
  }
  act(() => flushRaf());
  if (capturedWriteCallback) {
    act(() => capturedWriteCallback!());
  }
  act(() => flushRaf());
}

describe("Terminal WebGL renderer (#2078)", () => {
  it("loads the WebGL addon and wires up its context-loss handler", () => {
    renderTerminal();

    expect(h.webglInstances).toHaveLength(1);
    const webgl = h.webglInstances[0];
    // The addon that was constructed is the one handed to xterm.loadAddon.
    expect(h.loadedAddons).toContain(webgl);
    // A context-loss handler is registered so the renderer can fall back.
    expect(
      (webgl as unknown as { onContextLoss: ReturnType<typeof vi.fn> }).onContextLoss
    ).toHaveBeenCalledTimes(1);
    // The active renderer is surfaced on the container for diagnostics.
    const container = document.querySelector('[data-testid="terminal-renderer-tab-1"]');
    expect(container?.getAttribute("data-terminal-renderer")).toBe("webgl");
  });

  it("disposes the WebGL addon on context loss (falls back to DOM renderer)", () => {
    renderTerminal();

    const webgl = h.webglInstances[0];
    expect(webgl.dispose).not.toHaveBeenCalled();

    act(() => webgl.triggerContextLoss());

    // Disposing the addon makes xterm revert to its DOM renderer automatically.
    expect(webgl.dispose).toHaveBeenCalledTimes(1);
    const container = document.querySelector('[data-testid="terminal-renderer-tab-1"]');
    expect(container?.getAttribute("data-terminal-renderer")).toBe("dom");
  });

  it("re-fits the terminal once the DOM renderer has taken over (#4017)", async () => {
    renderTerminal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => flushRaf());

    const fit = h.fitInstances[0].fit;
    const webgl = h.webglInstances[0];
    act(() => webgl.triggerContextLoss());
    // The DOM renderer measures its own cell, so the WebGL-era grid is stale:
    // a re-fit is scheduled for the next frame, after the swap has measured.
    const fitsBeforeFrame = fit.mock.calls.length;
    act(() => flushRaf());
    expect(fit.mock.calls.length).toBe(fitsBeforeFrame + 1);
  });

  it("still mounts and renders via the DOM path when WebGL init fails", async () => {
    h.state.webglConstructThrows = true;

    // Must not throw even though the WebGL addon cannot be created.
    expect(() => renderTerminal()).not.toThrow();
    expect(h.webglInstances).toHaveLength(0);

    // The terminal is fully functional on the DOM path: output still flushes and
    // forces the full-viewport repaint (#1849) after a write.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    if (outputCallback) {
      act(() => outputCallback!(new Uint8Array([65, 66, 67])));
    }
    act(() => flushRaf());
    if (capturedWriteCallback) {
      act(() => capturedWriteCallback!());
    }
    act(() => flushRaf());

    expect(mockRefresh).toHaveBeenCalledWith(0, 23);
    const container = document.querySelector('[data-testid="terminal-renderer-tab-1"]');
    expect(container?.getAttribute("data-terminal-renderer")).toBe("dom");
  });
});

describe("Terminal per-flush refresh gating (#2107)", () => {
  it("skips the full-viewport refresh while the WebGL renderer is active", async () => {
    renderTerminal();

    // Precondition: WebGL activated, so the DOM-renderer paint fix is redundant.
    expect(h.webglInstances).toHaveLength(1);
    const container = document.querySelector('[data-testid="terminal-renderer-tab-1"]');
    expect(container?.getAttribute("data-terminal-renderer")).toBe("webgl");

    await pushOutputAndFlush();

    // Auto-scroll still runs; the redundant per-flush refresh does not.
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("resumes the full-viewport refresh after WebGL context loss falls back to DOM", async () => {
    renderTerminal();

    const webgl = h.webglInstances[0];
    act(() => webgl.triggerContextLoss());

    const container = document.querySelector('[data-testid="terminal-renderer-tab-1"]');
    expect(container?.getAttribute("data-terminal-renderer")).toBe("dom");

    await pushOutputAndFlush();

    // Back on the DOM path, the #1849 stale-row fix must fire again.
    expect(mockRefresh).toHaveBeenCalledWith(0, 23);
  });
});

describe("Terminal WebGL context per visible tab (#4308)", () => {
  it("does not create a WebGL context for a terminal mounted hidden", () => {
    renderTerminal(false);
    expect(h.webglInstances).toHaveLength(0);
    expect(rendererOf()).toBe("dom");
  });

  it("releases the context when the tab is hidden and reacquires it when shown", () => {
    renderTerminal(true);
    expect(liveWebglCount()).toBe(1);

    renderTerminal(false);
    expect(h.webglInstances[0].dispose).toHaveBeenCalledTimes(1);
    expect(liveWebglCount()).toBe(0);
    expect(rendererOf()).toBe("dom");

    renderTerminal(true);
    expect(h.webglInstances).toHaveLength(2);
    expect(liveWebglCount()).toBe(1);
    expect(rendererOf()).toBe("webgl");
  });

  it("retries WebGL after a context loss on the next time the tab is shown", () => {
    renderTerminal(true);
    act(() => h.webglInstances[0].triggerContextLoss());
    expect(rendererOf()).toBe("dom");

    renderTerminal(false);
    renderTerminal(true);
    expect(h.webglInstances).toHaveLength(2);
    expect(rendererOf()).toBe("webgl");
  });

  it("keeps the number of live contexts bounded with many visible tabs", () => {
    const tabIds = Array.from({ length: 20 }, (_, i) => `tab-${i}`);
    act(() => {
      root.render(
        <TerminalPortalProvider>
          {tabIds.map((id) => (
            <Terminal key={id} tabId={id} config={{ type: "local", config: {} }} isVisible={true} />
          ))}
        </TerminalPortalProvider>
      );
    });
    expect(liveWebglCount()).toBeLessThanOrEqual(DEFAULT_WEBGL_CONTEXT_CAPACITY);
    expect(liveWebglCount()).toBeGreaterThan(0);
    // The evicted (least recently shown) terminals render through the DOM path.
    expect(rendererOf("tab-0")).toBe("dom");
    expect(rendererOf("tab-19")).toBe("webgl");
  });

  it("releases every context when the terminals unmount", () => {
    renderTerminal(true);
    act(() => root.unmount());
    expect(liveWebglCount()).toBe(0);
    root = createRoot(container);
  });
});
