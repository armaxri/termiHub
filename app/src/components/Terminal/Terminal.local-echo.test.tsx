/**
 * Local echo in a serial tab (#7110): with the connection's "Local echo" on,
 * typed keys are written to the tab's own screen as they are sent — Enter as
 * a new line — and with it off (the default) nothing is echoed, so a device
 * that echoes never shows a character twice. The serial menu's switch takes
 * effect on the next key.
 */

import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances } from "@/test/mockXterm";
import type { ConnectionConfig } from "@/types/terminal";

// --- Mocks ---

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
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const mockCreateTerminal = vi.fn().mockResolvedValue("session-1");
const mockSetSessionLineEnding = vi.fn().mockResolvedValue(undefined);
const mockSendInput = vi.fn().mockResolvedValue(undefined);

vi.mock("@/services/api", () => ({
  createTerminal: (...args: unknown[]) => mockCreateTerminal(...args),
  sendInput: (...args: unknown[]) => mockSendInput(...args),
  setSessionLineEnding: (...args: unknown[]) => mockSetSessionLineEnding(...args),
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
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("session-1");
  mockSendInput.mockClear();
  capturedOnData = undefined;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const TAB_ID = "tab-1";
const serialConfig = (localEcho?: boolean): ConnectionConfig => ({
  type: "serial",
  config: { port: "/dev/ttyUSB0", baudRate: "115200", ...(localEcho ? { localEcho } : {}) },
});

setupSettingsRegion();

async function mountTerminal(config: ConnectionConfig): Promise<void> {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal tabId={TAB_ID} config={config} isVisible={true} existingSessionId={null} />
      </TerminalPortalProvider>
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(capturedOnData).toBeDefined();
}

/** What was written to the screen since `from`, as text. */
function writtenSince(from: number): string[] {
  const xterm = mockXtermInstances[mockXtermInstances.length - 1];
  return xterm.write.mock.calls.slice(from).map(([data]) => String(data));
}

function writeCount(): number {
  return mockXtermInstances[mockXtermInstances.length - 1].write.mock.calls.length;
}

describe("Terminal — serial local echo (#7110)", () => {
  it("echoes typed keys, with Enter as a new line, when the connection turns it on", async () => {
    await mountTerminal(serialConfig(true));
    expect(useAppStore.getState().tabLocalEcho[TAB_ID]).toBe(true);
    const before = writeCount();

    act(() => {
      capturedOnData!("A");
      capturedOnData!("T");
      capturedOnData!("\r");
    });

    expect(mockSendInput).toHaveBeenCalledTimes(3);
    expect(writtenSince(before)).toEqual(["A", "T", "\r\n"]);
  });

  it("echoes nothing by default", async () => {
    await mountTerminal(serialConfig());
    expect(useAppStore.getState().tabLocalEcho[TAB_ID]).toBe(false);
    const before = writeCount();

    act(() => capturedOnData!("AT\r"));

    expect(mockSendInput).toHaveBeenCalledTimes(1);
    expect(writtenSince(before)).toEqual([]);
  });

  it("follows the tab's switch from the next key", async () => {
    await mountTerminal(serialConfig());
    act(() => useAppStore.getState().setTabLocalEcho(TAB_ID, true));
    const before = writeCount();

    act(() => capturedOnData!("x"));

    expect(writtenSince(before)).toEqual(["x"]);
  });

  it("never echoes a non-serial tab", async () => {
    await mountTerminal({
      type: "ssh",
      config: { host: "example.test", port: 22, username: "u", localEcho: true },
    } as ConnectionConfig);
    act(() => useAppStore.getState().setTabLocalEcho(TAB_ID, true));
    const before = writeCount();

    act(() => capturedOnData!("x"));

    expect(writtenSince(before)).toEqual([]);
  });
});
