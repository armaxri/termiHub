/**
 * #7759: Terminal.tsx hands xterm a `linkHandler`, so an OSC 8 hyperlink is
 * activated through the app's own link flow (scheme allowlist, a question that
 * shows the real target) and never through xterm's `confirm()` + `window.open()`.
 */

import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { ILinkHandler } from "@xterm/xterm";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";
import { answerTerminalLinkConfirm, useTerminalLinkConfirmStore } from "./terminalLinks";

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

describe("Terminal — OSC 8 link handler (#7759)", () => {
  async function settle(): Promise<void> {
    await act(async () => {
      await wait(20);
    });
  }

  afterEach(() => answerTerminalLinkConfirm(false));

  it("keeps OSC 8 links of unknown schemes and other hosts plain text (#8834)", async () => {
    renderTerminal();
    await settle();

    const handler = xtermInstances[0].options.linkHandler as ILinkHandler | undefined;
    expect(handler).toBeDefined();
    // file:// links reach the handler; the OSC 8 filter decides which become links.
    expect(handler?.allowNonHttpProtocols).toBe(true);
    const calls = xtermInstances[0].parser.registerOscHandler.mock.calls as unknown as [
      number,
      (data: string) => boolean,
    ][];
    const filter = calls.find(([id]) => id === 8)?.[1];
    expect(filter).toBeDefined();
    // `true` swallows the sequence before xterm makes a link of it.
    expect(filter!(";javascript:alert(1)")).toBe(true);
    expect(filter!(";file://build-server/etc/hosts")).toBe(true);
    expect(filter!(";https://example.com")).toBe(false);
    expect(filter!(";file:///etc/hosts")).toBe(false);
    expect(filter!(";")).toBe(false);
  });

  it("registers a path link provider (#8834)", async () => {
    renderTerminal();
    await settle();
    expect(xtermInstances[0].registerLinkProvider).toHaveBeenCalledTimes(1);
  });

  it("asks about a link with the real target instead of calling window.open", async () => {
    const windowOpen = vi.spyOn(window, "open").mockImplementation(() => null);
    renderTerminal();
    await settle();

    const handler = xtermInstances[0].options.linkHandler as ILinkHandler;
    const range = { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } };
    await act(async () => {
      handler.activate(new MouseEvent("click", { ctrlKey: true }), "https://evil.example/x", range);
      await wait(0);
    });

    expect(useTerminalLinkConfirmStore.getState().pending?.uri).toBe("https://evil.example/x");
    expect(windowOpen).not.toHaveBeenCalled();
    windowOpen.mockRestore();
  });
});
