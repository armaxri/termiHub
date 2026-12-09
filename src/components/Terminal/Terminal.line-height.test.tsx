/**
 * #7137: the line height setting reaches open terminals, not only new ones,
 * and is clamped to what xterm accepts. xterm's `lineHeight` setter throws
 * below 1, so a value from an older settings file or a connection's terminal
 * options must never reach it unclamped.
 */

import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";

// --- Mocks ---

vi.mock("@xterm/xterm", async () => (await import("@/test/mockXterm")).createMockXtermModule());

const fitAddons = vi.hoisted(() => [] as Array<{ fit: ReturnType<typeof vi.fn> }>);

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
    dispose = vi.fn();
    constructor() {
      fitAddons.push(this);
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

// jsdom lays nothing out (offsetWidth/Height are 0), which the degenerate-fit
// guard would read as a parked terminal, so report a real-sized container.
const offsetWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 480,
  });
  useAppStore.setState(useAppStore.getInitialState());
  xtermInstances.length = 0;
  fitAddons.length = 0;
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("session-1");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  if (offsetWidthDesc) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidthDesc);
  if (offsetHeightDesc) {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeightDesc);
  }
  vi.useRealTimers();
});

const LOCAL_CONFIG = { type: "local" as const, config: {} };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function renderTerminal(): Promise<void> {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} existingSessionId={null} />
      </TerminalPortalProvider>
    );
  });
  await act(async () => {
    await wait(20);
  });
}

setupSettingsRegion();

describe("Terminal — line height reaches open terminals (#7137)", () => {
  it("builds the terminal with the default line height of 1", async () => {
    await renderTerminal();
    expect(xtermInstances).toHaveLength(1);
    expect(xtermInstances[0].options.lineHeight).toBe(1);
  });

  it("applies a changed line height to an open terminal and re-fits it", async () => {
    await renderTerminal();
    expect(fitAddons).toHaveLength(1);
    const fitsBefore = fitAddons[0].fit.mock.calls.length;

    await act(async () => {
      seedSettings({ lineHeight: 1.5 });
      await wait(20);
    });

    expect(xtermInstances).toHaveLength(1);
    expect(xtermInstances[0].options.lineHeight).toBe(1.5);
    expect(fitAddons[0].fit.mock.calls.length).toBeGreaterThan(fitsBefore);
  });

  it("clamps a saved line height below 1 to 1, at creation and live", async () => {
    seedSettings({ lineHeight: 0.8 });
    await renderTerminal();
    expect(xtermInstances[0].options.lineHeight).toBe(1);

    await act(async () => {
      seedSettings({ lineHeight: 0.9 });
      await wait(20);
    });
    expect(xtermInstances[0].options.lineHeight).toBe(1);
  });

  it("lets a tab's own line height win, clamped, on a live change", async () => {
    await renderTerminal();

    await act(async () => {
      useAppStore.setState({ tabTerminalOptions: { "tab-1": { lineHeight: 1.8 } } });
      await wait(20);
    });
    expect(xtermInstances[0].options.lineHeight).toBe(1.8);

    await act(async () => {
      useAppStore.setState({ tabTerminalOptions: { "tab-1": { lineHeight: 0.5 } } });
      await wait(20);
    });
    expect(xtermInstances[0].options.lineHeight).toBe(1);
  });
});
