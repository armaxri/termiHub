/**
 * The terminal must expose its output to assistive technology when the
 * user enables Screen Reader Mode. xterm's `screenReaderMode` mirrors output into
 * an offscreen live region a screen reader can read; these tests pin that the
 * setting drives that xterm option both at construction and on a live change.
 */

import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { terminalLeaveDescription } from "./terminalLeaveKeys";
import {
  __resetTerminalMouseModeHintForTest,
  currentTerminalMouseModeHint,
  hideTerminalMouseModeHint,
} from "./terminalMouseMode";
import { useAppStore } from "@/store/appStore";
// The shared mock records every constructed instance in `mockXtermInstances`,
// each seeding `options` from its constructor args so the ctor-provided
// `screenReaderMode` is observable (the live-update effect mutates the same object).
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";

// --- Mocks ---

// With xterm's helper textarea, the terminal's input, which #6594 names.
vi.mock("@xterm/xterm", async () => {
  const { MockXTerm } = await import("@/test/mockXterm");
  class MockXTermWithInput extends MockXTerm {
    textarea: HTMLTextAreaElement = document.createElement("textarea");
  }
  return { Terminal: MockXTermWithInput };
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

vi.mock("@/services/keybindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/keybindings")>()),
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
  __resetTerminalMouseModeHintForTest();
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

function renderTerminal(title?: string): void {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal
          tabId="tab-1"
          config={LOCAL_CONFIG}
          isVisible={true}
          existingSessionId={null}
          title={title}
        />
      </TerminalPortalProvider>
    );
  });
}

/** The terminal's input: xterm's helper textarea. */
function terminalInput(): HTMLTextAreaElement {
  return (xtermInstances[0] as unknown as { textarea: HTMLTextAreaElement }).textarea;
}

setupSettingsRegion();

describe("Terminal — screen-reader mode reflects the setting", () => {
  it("enables xterm screenReaderMode when the setting is on", async () => {
    seedSettings({ screenReaderMode: true });

    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances).toHaveLength(1);
    expect(xtermInstances[0].options.screenReaderMode).toBe(true);
  });

  it("leaves xterm screenReaderMode off by default", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances).toHaveLength(1);
    expect(xtermInstances[0].options.screenReaderMode).toBe(false);
  });

  it("turns xterm screenReaderMode on live when the setting is toggled on", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });
    expect(xtermInstances[0].options.screenReaderMode).toBe(false);

    await act(async () => {
      seedSettings({ screenReaderMode: true });
      await wait(20);
    });

    expect(xtermInstances[0].options.screenReaderMode).toBe(true);
  });
});

describe("Terminal — stronger terminal contrast reflects the setting (#6550)", () => {
  it("keeps the 3:1 contrast floor by default", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances[0].options.minimumContrastRatio).toBe(3);
  });

  it("raises the floor to 7:1 when the setting is on, live", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    await act(async () => {
      seedSettings({ strongerTerminalContrast: true });
      await wait(20);
    });

    expect(xtermInstances[0].options.minimumContrastRatio).toBe(7);
  });
});

describe("Terminal — the input is named after its session (#6594)", () => {
  it("names the input after the tab's title", async () => {
    renderTerminal("prod-db");
    await act(async () => {
      await wait(20);
    });

    expect(terminalInput().getAttribute("aria-label")).toBe("Terminal: prod-db");
  });

  it("renames the input when the tab is renamed", async () => {
    renderTerminal("prod-db");
    await act(async () => {
      await wait(20);
    });

    renderTerminal("prod-db (primary)");
    expect(terminalInput().getAttribute("aria-label")).toBe("Terminal: prod-db (primary)");
    // The same xterm: a rename relabels, it does not rebuild the terminal.
    expect(xtermInstances).toHaveLength(1);
  });

  it("leaves xterm's own name when there is no title", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(terminalInput().hasAttribute("aria-label")).toBe(false);
  });
});

describe("Terminal — the input names the keys that leave it (#8497)", () => {
  it("describes the input with the leave keys", async () => {
    renderTerminal("prod-db");
    await act(async () => {
      await wait(20);
    });

    const input = terminalInput();
    const id = input.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    const description = xtermInstances[0].element.querySelector(`[id="${id}"]`);
    expect(description?.textContent).toBe(terminalLeaveDescription());
    expect(description?.textContent).toMatch(/^Press (Cmd|Ctrl)\+F6 to move to the next area/);
  });
});

describe("Terminal — selecting while a program uses the mouse (#8831)", () => {
  type CsiCallback = (params: (number | number[])[]) => boolean;

  /** Feed `CSI ? <params> h` through the DECSET handler the terminal wired. */
  function decset(...params: number[]): boolean {
    const register = xtermInstances[0].parser.registerCsiHandler as unknown as {
      mock: { calls: [{ prefix?: string; final: string }, CsiCallback][] };
    };
    const call = register.mock.calls.find(([id]) => id.prefix === "?" && id.final === "h");
    if (!call) throw new Error("no DECSET handler registered");
    return call[1](params);
  }

  it("turns on Option+drag selection for macOS", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });

    expect(xtermInstances[0].options.macOptionClickForcesSelection).toBe(true);
    // Option+key still types its character (German "@" is Option+L).
    expect(xtermInstances[0].options.macOptionIsMeta).toBeUndefined();
  });

  it("offers the mouse-mode chip once, the first time the program turns reporting on", async () => {
    renderTerminal();
    await act(async () => {
      await wait(20);
    });
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();

    expect(decset(1000, 1006)).toBe(false);
    expect(currentTerminalMouseModeHint("tab-1")).toMatch(/^This program uses the mouse\./);

    // The chip times out; the program turning reporting on again (tmux
    // re-attach, vim re-entered) does not bring it back.
    act(() => hideTerminalMouseModeHint("tab-1"));
    decset(1000);
    decset(1003);
    expect(currentTerminalMouseModeHint("tab-1")).toBeNull();
  });
});
