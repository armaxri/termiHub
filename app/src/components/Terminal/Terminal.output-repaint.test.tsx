import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { WRITE_SLICE_BYTES } from "@/utils/slicedWrite";

// Regression test for #1849: terminal output painted out of order (a later
// prompt line rendered between an earlier command's output lines) until the tab
// is resized. The maintainer confirmed a resize fixes it, proving the xterm.js
// buffer is correct but the DOM renderer paints rows at stale positions during
// rapid scrolling output (Windows ConPTY redrawing a `git status`). The fix
// forces a full-viewport `xterm.refresh(0, rows - 1)` after each output flush so
// the repaint is deterministic without a manual resize. This test locks in that
// the refresh is issued on the output path.

let capturedWriteCallback: (() => void) | null = null;
let outputWrites: { bytes: number; parsed: () => void }[] = [];
/** The output write xterm refuses (its overflow guard), counted from 0. */
let refusedWrite = Infinity;
let capturedOnScrollHandler: (() => void) | null = null;
const mockScrollToBottom = vi.fn();
const mockRefresh = vi.fn();
const mockBuffer = {
  active: { viewportY: 100, baseY: 100, length: 1, getLine: vi.fn() },
};

// Extends the shared MockXTerm, overriding only the members this suite drives:
// the onScroll/write callbacks are captured into file-local variables and the
// buffer/scrollToBottom/refresh spies are the module-level ones the test asserts.
vi.mock("@xterm/xterm", async () => {
  const { MockXTerm } = await import("@/test/mockXterm");
  class OutputRepaintXTerm extends MockXTerm {
    onScroll = vi.fn((handler: () => void) => {
      capturedOnScrollHandler = handler;
      return { dispose: vi.fn() };
    });
    write = vi.fn((data: unknown, cb?: () => void) => {
      if (data instanceof Uint8Array && cb && outputWrites.length === refusedWrite) {
        refusedWrite = Infinity;
        throw new Error("write data discarded");
      }
      capturedWriteCallback = cb ?? null;
      if (data instanceof Uint8Array && cb) outputWrites.push({ bytes: data.length, parsed: cb });
    });
    scrollToBottom = mockScrollToBottom;
    refresh = mockRefresh;
    buffer = mockBuffer;
  }
  return { Terminal: OutputRepaintXTerm };
});

// This is the DOM-renderer regression (#1849): the forced full-viewport refresh
// only runs on the DOM path (#2107). Force WebGL to be unavailable so the
// terminal falls back to the DOM renderer and the refresh is exercised.
vi.mock("@xterm/addon-webgl", () => {
  class MockWebglAddon {
    constructor() {
      throw new Error("WebGL2 context unavailable");
    }
  }
  return { WebglAddon: MockWebglAddon };
});

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
    dispose = vi.fn();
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

let outputCallback: ((data: Uint8Array) => void) | null = null;

globalThis.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

let rafCallbacks: Array<() => void> = [];
const originalRAF = globalThis.requestAnimationFrame;
const originalCAF = globalThis.cancelAnimationFrame;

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
});

function flushRaf() {
  const cbs = [...rafCallbacks];
  rafCallbacks = [];
  cbs.forEach((cb) => cb());
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  capturedWriteCallback = null;
  outputWrites = [];
  refusedWrite = Infinity;
  capturedOnScrollHandler = null;
  mockScrollToBottom.mockClear();
  mockRefresh.mockClear();
  mockBuffer.active.viewportY = 100;
  mockBuffer.active.baseY = 100;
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

function renderTerminal() {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal tabId="tab-1" config={{ type: "local", config: {} }} isVisible={true} />
      </TerminalPortalProvider>
    );
  });
}

async function pushOutputAndFlush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });

  if (outputCallback) {
    act(() => {
      outputCallback!(new Uint8Array([65, 66, 67]));
    });
  }

  // Flush the output RAF (flushOutput → xterm.write)
  act(() => flushRaf());

  // Run the write callback (afterWrite schedules the repaint RAF)
  if (capturedWriteCallback) {
    act(() => capturedWriteCallback!());
  }

  // Flush the scroll/refresh RAF
  act(() => flushRaf());
}

describe("Terminal output repaint (#1849)", () => {
  it("forces a full-viewport refresh after appended output", async () => {
    renderTerminal();
    await pushOutputAndFlush();

    expect(mockRefresh).toHaveBeenCalledWith(0, 23);
  });

  it("still refreshes when the user has scrolled up (stale rows stay correct)", async () => {
    renderTerminal();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    // Simulate the user scrolling away from the bottom: onScroll marks the
    // terminal as scrolled-up so auto-scroll is suppressed.
    mockBuffer.active.viewportY = 50;
    mockBuffer.active.baseY = 100;
    expect(capturedOnScrollHandler).not.toBeNull();
    act(() => capturedOnScrollHandler!());
    mockScrollToBottom.mockClear();
    mockRefresh.mockClear();

    if (outputCallback) {
      act(() => {
        outputCallback!(new Uint8Array([68, 69, 70]));
      });
    }
    act(() => flushRaf());
    if (capturedWriteCallback) {
      act(() => capturedWriteCallback!());
    }
    act(() => flushRaf());

    // Auto-scroll is suppressed while scrolled up, but the viewport is still
    // repainted so no stale rows are left behind.
    expect(mockScrollToBottom).not.toHaveBeenCalled();
    expect(mockRefresh).toHaveBeenCalledWith(0, 23);
  });

  it("hands a flood to xterm one slice at a time and repaints once per frame (#6074, #6353)", async () => {
    renderTerminal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(outputCallback).not.toBeNull();
    act(() => outputCallback!(new Uint8Array(2 * WRITE_SLICE_BYTES + 1)));
    act(() => flushRaf());
    // One slice in xterm; the next one comes from its write callback.
    expect(outputWrites.map((w) => w.bytes)).toEqual([WRITE_SLICE_BYTES]);
    mockRefresh.mockClear();

    act(() => outputWrites[0].parsed());
    expect(outputWrites.map((w) => w.bytes)).toEqual([WRITE_SLICE_BYTES, WRITE_SLICE_BYTES]);
    act(() => outputWrites[1].parsed());
    expect(outputWrites.map((w) => w.bytes)).toEqual([WRITE_SLICE_BYTES, WRITE_SLICE_BYTES, 1]);
    act(() => outputWrites[2].parsed());
    expect(mockRefresh).not.toHaveBeenCalled();
    act(() => flushRaf());
    // The three slices parsed within one frame share one repaint.
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("writes a slice xterm refused again once the retry timer fires (#6074)", async () => {
    renderTerminal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    refusedWrite = 1;
    act(() => outputCallback!(new Uint8Array(WRITE_SLICE_BYTES + 5)));
    act(() => flushRaf());
    expect(outputWrites.map((w) => w.bytes)).toEqual([WRITE_SLICE_BYTES]);
    // Its callback hands the next slice, which xterm refuses: it stays staged.
    act(() => outputWrites[0].parsed());
    expect(outputWrites).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
    });
    act(() => flushRaf());
    expect(outputWrites.map((w) => w.bytes)).toEqual([WRITE_SLICE_BYTES, 5]);
  });

  it("skips the post-write scroll and repaint when the tab unmounts before the frame (#5464)", async () => {
    // A tab that closes (or reconnects) between a write and its next frame has
    // its xterm disposed; xterm's renderer is then gone and scrolling it threw an
    // uncaught "reading 'dimensions'" TypeError.
    renderTerminal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    if (outputCallback) {
      act(() => {
        outputCallback!(new Uint8Array([71, 72, 73]));
      });
    }
    act(() => flushRaf());
    expect(capturedWriteCallback).not.toBeNull();
    act(() => capturedWriteCallback!());
    mockScrollToBottom.mockClear();
    mockRefresh.mockClear();

    act(() => root.unmount());
    flushRaf();

    expect(mockScrollToBottom).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
    // afterEach unmounts again; give it a fresh root.
    root = createRoot(container);
  });
});
