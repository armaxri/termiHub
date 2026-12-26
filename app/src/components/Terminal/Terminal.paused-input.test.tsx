/**
 * #9117: a terminal that takes no input does not look live and does not drop
 * keys silently. While paused the cursor is hidden; a key it does not send
 * nudges the pane notice; once input is ready again nothing of this shows.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances } from "@/test/mockXterm";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";
import { forgetInputNudge, PAUSED_CURSOR_COLOR } from "./inputReady";
import {
  connected,
  evicted,
  sessionLost,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";

let capturedOnData: ((data: string) => void) | undefined;

vi.mock("@xterm/xterm", async () => {
  const { MockXTerm } = await import("@/test/mockXterm");
  const { vi: vitest } = await import("vitest");

  class InputMockXTerm extends MockXTerm {
    onData = vitest.fn((cb: (data: string) => void) => {
      capturedOnData = cb;
      return { dispose: vitest.fn() };
    });
  }

  return { Terminal: InputMockXTerm };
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

vi.mock("@xterm/addon-search", () => {
  class MockSearchAddon {
    onDidChangeResults = vi.fn(() => ({ dispose: vi.fn() }));
    dispose = vi.fn();
  }
  return { SearchAddon: MockSearchAddon };
});

vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({ cursor: "#ffffff" })),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const mockCreateTerminal = vi.fn().mockResolvedValue("fresh-session");
const mockSendInput = vi.fn().mockResolvedValue(undefined);
const mockResizeTerminal = vi.fn().mockResolvedValue(undefined);
const mockReplayScrollback = vi
  .fn()
  .mockResolvedValue({ data: new Uint8Array(), endOffset: 0, epoch: 1, coming: false });

vi.mock("@/services/api", () => ({
  createTerminal: (...args: unknown[]) => mockCreateTerminal(...args),
  sendInput: (...args: unknown[]) => mockSendInput(...args),
  resizeTerminal: (...args: unknown[]) => mockResizeTerminal(...args),
  closeTerminal: vi.fn().mockResolvedValue(undefined),
  detachPersistentTab: vi.fn().mockResolvedValue(0),
  getAgentSessionBuffer: vi
    .fn()
    .mockResolvedValue({ data: new Uint8Array(), endOffset: 0, epoch: 1, coming: false }),
  replaySessionScrollback: (...args: unknown[]) => mockReplayScrollback(...args),
}));

vi.mock("@/services/events", () => ({
  terminalDispatcher: {
    init: vi.fn().mockResolvedValue(undefined),
    subscribeOutput: vi.fn(() => vi.fn()),
    subscribeExit: vi.fn(() => vi.fn()),
    clearPendingExit: vi.fn(),
    holdOutput: () => ({ drain: () => [], release: vi.fn() }),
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

const harness = installSessionLifecycleHarness();
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  mockCreateTerminal.mockClear();
  mockSendInput.mockClear();
  mockResizeTerminal.mockClear();
  capturedOnData = undefined;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  container.remove();
  vi.useRealTimers();
});

const LOCAL_CONFIG = { type: "local" as const, config: {} };

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
}

async function mountTerminal() {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal
          tabId="tab-1"
          config={LOCAL_CONFIG}
          isVisible={true}
          existingSessionId="session-1"
        />
      </TerminalPortalProvider>
    );
  });
  await settle();
  expect(capturedOnData).toBeDefined();
}

let dropped: ReturnType<typeof vi.fn<(e: Event) => void>>;
beforeEach(() => {
  forgetInputNudge("tab-1");
  dropped = vi.fn<(e: Event) => void>();
  document.addEventListener(INPUT_DROPPED_EVENT, dropped);
});
afterEach(() => {
  document.removeEventListener(INPUT_DROPPED_EVENT, dropped);
});

function xterm() {
  return mockXtermInstances[mockXtermInstances.length - 1];
}

function expectLiveCursor() {
  expect(xterm().options.cursorBlink).toBe(true);
  expect(xterm().options.cursorStyle).toBe("block");
  expect((xterm().options.theme as { cursor?: string }).cursor).toBe("#ffffff");
}

function expectPausedCursor() {
  expect(xterm().options.cursorBlink).toBe(false);
  expect((xterm().options.theme as { cursor?: string }).cursor).toBe(PAUSED_CURSOR_COLOR);
}

describe("Terminal — paused input (#9117)", () => {
  it("keeps the live cursor and sends keys without a nudge when connected", async () => {
    await ensureSessionSubscribed();
    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await mountTerminal();
    mockSendInput.mockClear();

    expectLiveCursor();
    act(() => capturedOnData!("ls\r"));
    expect(mockSendInput).toHaveBeenCalledWith("session-1", "ls\r");
    expect(dropped).not.toHaveBeenCalled();
    expect(document.querySelector("[data-input-paused]")).toBeNull();
  });

  it("hides the cursor while taken over and restores it after Reclaim", async () => {
    await ensureSessionSubscribed();
    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await mountTerminal();

    harness.transport.setSession("tab-1", evicted());
    await flushSessionRegion();
    expectPausedCursor();
    expect(document.querySelector("[data-input-paused='true']")).not.toBeNull();

    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    expectLiveCursor();
    expect(document.querySelector("[data-input-paused]")).toBeNull();
  });

  it("nudges the pane notice when a typed key is not sent", async () => {
    await ensureSessionSubscribed();
    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await mountTerminal();
    harness.transport.setSession("tab-1", evicted());
    await flushSessionRegion();
    mockSendInput.mockClear();

    act(() => capturedOnData!("x"));
    expect(mockSendInput).not.toHaveBeenCalled();
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("drops the terminal's own replies quietly", async () => {
    await ensureSessionSubscribed();
    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await mountTerminal();
    harness.transport.setSession("tab-1", evicted());
    await flushSessionRegion();

    // A focus report is the terminal's own reply, not a keystroke.
    act(() => capturedOnData!("\x1b[I"));
    expect(dropped).not.toHaveBeenCalled();
  });

  it("hides the cursor and drops keys once the session is lost", async () => {
    await ensureSessionSubscribed();
    harness.transport.setSession("tab-1", connected());
    await flushSessionRegion();
    await mountTerminal();
    expectLiveCursor();

    // The terminal may still hold the lost session's id: it takes no input.
    harness.transport.setSession("tab-1", sessionLost("gone"));
    await flushSessionRegion();
    expectPausedCursor();
    mockSendInput.mockClear();
    act(() => capturedOnData!("x"));
    expect(mockSendInput).not.toHaveBeenCalled();
    expect(dropped).toHaveBeenCalledTimes(1);
  });
});
