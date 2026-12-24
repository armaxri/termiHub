/**
 * A terminal whose tab is not shown marks the tab when it rings the bell or
 * prints output (#8360), and showing the tab clears the mark. The shown
 * terminal never marks its tab; it flashes instead, unless Settings ▸ Terminal
 * ▸ Bell is off (#8495).
 */

import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";
import { installClock } from "@/utils/clock";
import { OUTPUT_SETTLE_MS, resetTabActivityForTest, useTabActivityStore } from "./tabActivity";
import { BELL_FLASH_CLASS, BELL_FLASH_MS, resetTerminalBellForTest } from "./terminalBell";

// --- Mocks ---

vi.mock("@xterm/xterm", async () => (await import("@/test/mockXterm")).createMockXtermModule());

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

vi.mock("@xterm/addon-serialize", () => {
  class MockSerializeAddon {
    serialize = vi.fn(() => "");
    dispose = vi.fn();
  }
  return { SerializeAddon: MockSerializeAddon };
});

vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const mockCreateTerminal = vi.fn().mockResolvedValue("session-1");

vi.mock("@/services/api", () => ({
  createTerminal: (...args: unknown[]) => mockCreateTerminal(...args),
  sendInput: vi.fn().mockResolvedValue(undefined),
  setSessionLineEnding: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminal: vi.fn().mockResolvedValue(undefined),
  detachPersistentTab: vi.fn().mockResolvedValue(0),
  getAgentSessionBuffer: vi
    .fn()
    .mockResolvedValue({ data: new Uint8Array(), endOffset: 0, epoch: 1, coming: false }),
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
  isShellReservedKey: vi.fn(() => false),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
}));

globalThis.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

let container: HTMLDivElement;
let root: Root;
let monotonic = 0;
let restoreClock: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  monotonic = 0;
  restoreClock = installClock({ monotonic: () => monotonic });
  useAppStore.setState(useAppStore.getInitialState());
  resetTabActivityForTest();
  resetTerminalBellForTest();
  xtermInstances.length = 0;
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("session-1");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreClock();
  resetTabActivityForTest();
  vi.useRealTimers();
});

const LOCAL_CONFIG = { type: "local" as const, config: {} };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const activity = () => useTabActivityStore.getState().activity["tab-1"];

async function renderTerminal(isVisible: boolean): Promise<void> {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal
          tabId="tab-1"
          config={LOCAL_CONFIG}
          isVisible={isVisible}
          existingSessionId={null}
          title="build"
        />
      </TerminalPortalProvider>
    );
  });
  await act(async () => {
    await wait(20);
  });
}

type Listener = () => void;
const listenersOf = (spy: unknown): Listener[] =>
  (spy as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c[0] as Listener);
const ring = () => act(() => listenersOf(xtermInstances[0].onBell).forEach((l) => l()));
const print = () => act(() => listenersOf(xtermInstances[0].onWriteParsed).forEach((l) => l()));

setupSettingsRegion();

describe("Terminal — background tab activity (#8360)", () => {
  it("marks its tab when it rings while not shown, and clears it when shown", async () => {
    await renderTerminal(false);
    ring();
    expect(activity()).toBe("bell");

    await renderTerminal(true);
    expect(activity()).toBeUndefined();
  });

  it("marks its tab for output while not shown, after the session's start", async () => {
    await renderTerminal(false);
    print();
    expect(activity()).toBeUndefined();
    monotonic += OUTPUT_SETTLE_MS;
    print();
    expect(activity()).toBe("output");
  });

  it("never marks its tab while shown", async () => {
    await renderTerminal(true);
    monotonic += OUTPUT_SETTLE_MS;
    ring();
    print();
    expect(activity()).toBeUndefined();
  });

  it("forgets its tab's mark when it goes", async () => {
    await renderTerminal(false);
    ring();
    act(() => root.unmount());
    expect(activity()).toBeUndefined();
    root = createRoot(container);
  });
});

describe("Terminal — visual bell of the shown terminal (#8495)", () => {
  const terminalEl = () =>
    document.querySelector<HTMLElement>('[data-testid="terminal-renderer-tab-1"]');

  it("flashes the shown terminal when it rings", async () => {
    await renderTerminal(true);
    ring();
    expect(terminalEl()?.classList.contains(BELL_FLASH_CLASS)).toBe(true);
    await act(async () => {
      await wait(BELL_FLASH_MS);
    });
    expect(terminalEl()?.classList.contains(BELL_FLASH_CLASS)).toBe(false);
  });

  it("does not flash a terminal whose tab is not shown", async () => {
    await renderTerminal(false);
    ring();
    expect(terminalEl()?.classList.contains(BELL_FLASH_CLASS)).toBe(false);
  });

  it("does not flash when the bell is off", async () => {
    seedSettings({ terminalBell: "off" });
    await renderTerminal(true);
    ring();
    expect(terminalEl()?.classList.contains(BELL_FLASH_CLASS)).toBe(false);
  });
});
