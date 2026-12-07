/**
 * #5309 (#5191): ANSI text readability is enforced per cell at render time by
 * xterm's `minimumContrastRatio`, not by nudging the palette (which also paints
 * backgrounds). These tests pin that every terminal is built with the 3:1 floor.
 */

import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { TERMINAL_MIN_CONTRAST_RATIO } from "./terminalContrast";
// The real engine (the `@/themes` barrel is stubbed below): the terminal reads
// the applied theme's highContrast flag from it (#6636).
import { applyTheme as applyEngineTheme } from "@/themes/engine";
// The shared mock records every constructed instance in `mockXtermInstances`,
// each seeding `options` from its constructor args.
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";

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

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  xtermInstances.length = 0;
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("session-1");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  applyEngineTheme("dark");
  container.remove();
  vi.useRealTimers();
});

const LOCAL_CONFIG = { type: "local" as const, config: {} };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function renderTerminal(): void {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} existingSessionId={null} />
      </TerminalPortalProvider>
    );
  });
}

setupSettingsRegion();

describe("Terminal — render-time ANSI contrast floor (#5309)", () => {
  it("the floor is at least the 3:1 #5191 requires", () => {
    expect(TERMINAL_MIN_CONTRAST_RATIO).toBeGreaterThanOrEqual(3);
  });

  it("builds every xterm instance with minimumContrastRatio >= 3", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances).toHaveLength(1);
    expect(xtermInstances[0].options.minimumContrastRatio).toBe(TERMINAL_MIN_CONTRAST_RATIO);
    expect(xtermInstances[0].options.minimumContrastRatio).toBeGreaterThanOrEqual(3);
  });
});

describe("Terminal — high-contrast themes imply the 7:1 floor (#6636)", () => {
  it("builds the terminal at 7:1 under a high-contrast theme with the setting off", async () => {
    applyEngineTheme("high-contrast-light");
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances[0].options.minimumContrastRatio).toBe(7);
  });

  it("follows a live theme switch into and out of a high-contrast theme", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });
    expect(xtermInstances[0].options.minimumContrastRatio).toBe(3);

    await act(async () => {
      applyEngineTheme("high-contrast-dark");
      await wait(20);
    });
    expect(xtermInstances[0].options.minimumContrastRatio).toBe(7);

    await act(async () => {
      applyEngineTheme("light");
      await wait(20);
    });
    expect(xtermInstances[0].options.minimumContrastRatio).toBe(3);
  });
});
