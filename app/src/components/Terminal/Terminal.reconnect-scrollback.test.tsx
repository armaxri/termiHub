/**
 * Regression test for #1126 — reconnect must preserve the xterm scrollback.
 *
 * `reconnectTerminal` bumps `terminalRetryCounters`, which is a dependency of
 * the terminal-creation effect. That re-runs the effect: the cleanup disposes
 * the current xterm instance and a fresh one is created. For a *direct*
 * connection there is no server-side buffer to re-fetch, so without an explicit
 * snapshot/replay the scrollback the disconnect overlay promises
 * ("Scrollback is preserved below") is gone — and if the reconnect then fails,
 * the pane is blank, contradicting the overlay copy.
 *
 * The fix serializes the old instance's scrollback in cleanup (before dispose)
 * and replays it into the fresh instance right after `xterm.open()`, before the
 * new session resolves. This test asserts that replay happens.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";
import { CommandMarkTracker, type CommandMarksSnapshot } from "@/services/commandMarks";

// --- Mocks ---

// A distinctive serialized snapshot the SerializeAddon mock returns, so the
// test can prove the fresh instance replayed the previous instance's buffer.
const SERIALIZED_SCROLLBACK = "\x1b[32mprevious scrollback line\x1b[0m\r\n";

// Track every xterm instance created, in order, with its write() spy so the
// test can distinguish the disposed instance from the fresh one. The shared mock
// records each constructed instance in `mockXtermInstances`.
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

// The SerializeAddon returns the distinctive snapshot only once a session has
// been established (i.e. the instance has "content"). We approximate that by
// returning the snapshot unconditionally; the production guard only replays a
// non-empty snapshot, and only for a subsequent instance.
const serializeCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("@xterm/addon-serialize", () => {
  class MockSerializeAddon {
    serialize = vi.fn(() => {
      serializeCalls.count += 1;
      return SERIALIZED_SCROLLBACK;
    });
    dispose = vi.fn();
  }
  return { SerializeAddon: MockSerializeAddon };
});

vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const mockCreateTerminal = vi.fn().mockResolvedValue("fresh-session");

vi.mock("@/services/api", () => ({
  createTerminal: (...args: unknown[]) => mockCreateTerminal(...args),
  cancelConnecting: vi.fn().mockResolvedValue(undefined),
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
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("fresh-session");
  serializeCalls.count = 0;
  xtermInstances.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const LOCAL_CONFIG = {
  type: "local" as const,
  config: { shell: "/bin/bash" },
};

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("Terminal — scrollback survives reconnect (#1126)", () => {
  it("replays the prior xterm scrollback into the fresh instance on reconnect", async () => {
    act(() => {
      root.render(
        <TerminalPortalProvider>
          <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} />
        </TerminalPortalProvider>
      );
    });
    await act(async () => {
      await wait(50);
    });

    // One xterm instance created on mount; it connected the initial session.
    const initialInstanceCount = xtermInstances.length;
    expect(initialInstanceCount).toBeGreaterThanOrEqual(1);
    const firstInstance = xtermInstances[initialInstanceCount - 1];

    // User clicks "Reconnect": bumps the retry counter, which re-runs the
    // terminal-creation effect (dispose old xterm → create new xterm).
    act(() => {
      useAppStore.getState().reconnectTerminal("tab-1");
    });
    await act(async () => {
      await wait(50);
    });

    // A fresh xterm instance must have been created for the reconnect, and the
    // previous instance disposed.
    expect(xtermInstances.length).toBeGreaterThan(initialInstanceCount);
    expect(firstInstance.dispose).toHaveBeenCalled();

    // The fresh instance must have replayed the previous instance's serialized
    // scrollback — this is what keeps "Scrollback is preserved below" true when
    // a reconnect fails. Without the fix, the fresh instance never receives it.
    const freshInstance = xtermInstances[xtermInstances.length - 1];
    const replayed = freshInstance.write.mock.calls.some(
      (call) => call[0] === SERIALIZED_SCROLLBACK
    );
    expect(replayed).toBe(true);
  });

  it("rebuilds the OSC 133 command marks after replaying the snapshot (#3420)", async () => {
    const marks: CommandMarksSnapshot = {
      commands: [{ prompt: { line: 2, offset: 0 }, exitCode: 1 }],
    };
    const exportSpy = vi
      .spyOn(CommandMarkTracker.prototype, "exportSnapshot")
      .mockReturnValue(marks);
    const restoreSpy = vi.spyOn(CommandMarkTracker.prototype, "restoreSnapshot");
    try {
      act(() => {
        root.render(
          <TerminalPortalProvider>
            <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} />
          </TerminalPortalProvider>
        );
      });
      await act(async () => {
        await wait(50);
      });
      // Nothing to restore on the very first mount.
      expect(restoreSpy).not.toHaveBeenCalled();

      act(() => {
        useAppStore.getState().reconnectTerminal("tab-1");
      });
      await act(async () => {
        await wait(50);
      });

      // The marks exported at teardown are restored into the fresh tracker —
      // after the snapshot write was parsed (the write callback), exactly once.
      expect(exportSpy).toHaveBeenCalled();
      expect(restoreSpy).toHaveBeenCalledTimes(1);
      expect(restoreSpy).toHaveBeenCalledWith(marks);
      const fresh = xtermInstances[xtermInstances.length - 1];
      const snapshotWrite = fresh.write.mock.calls.findIndex(
        (call) => call[0] === SERIALIZED_SCROLLBACK
      );
      expect(snapshotWrite).toBeGreaterThanOrEqual(0);
      expect(restoreSpy.mock.invocationCallOrder[0]).toBeGreaterThan(
        fresh.write.mock.invocationCallOrder[snapshotWrite]
      );
    } finally {
      exportSpy.mockRestore();
      restoreSpy.mockRestore();
    }
  });
});

describe("Terminal — scrollback serialization only when needed (#4308)", () => {
  it("does not serialize the scrollback on a plain unmount (tab close)", async () => {
    act(() => {
      root.render(
        <TerminalPortalProvider>
          <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} />
        </TerminalPortalProvider>
      );
    });
    await act(async () => {
      await wait(50);
    });

    // Closing the tab discards the xterm for good — no snapshot is needed, so
    // serializing a possibly multi-MB buffer would only delay the close.
    act(() => {
      root.render(<TerminalPortalProvider>{null}</TerminalPortalProvider>);
    });
    expect(serializeCalls.count).toBe(0);
  });

  it("serializes the scrollback exactly once on a reconnect", async () => {
    act(() => {
      root.render(
        <TerminalPortalProvider>
          <Terminal tabId="tab-1" config={LOCAL_CONFIG} isVisible={true} />
        </TerminalPortalProvider>
      );
    });
    await act(async () => {
      await wait(50);
    });
    act(() => {
      useAppStore.getState().reconnectTerminal("tab-1");
    });
    await act(async () => {
      await wait(50);
    });
    expect(serializeCalls.count).toBe(1);
  });
});
