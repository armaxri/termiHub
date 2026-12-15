/**
 * Regression tests for #7394: an agent-hosted serial tab whose agent reopens a
 * replugged port **in place, in the same session** (#5396 / #7111).
 *
 * The agent runs the reconnect loop itself and reports `Waiting → Connecting →
 * Reconnected`; the region marks such a tab `agentReconnect`. The desktop has
 * nothing to re-drive: the session, its I/O and the tab's terminal stay as they
 * are. Before the fix the reconnect observer re-drove the tab on the
 * `waiting → connecting` edge, which rebuilt the xterm and waited for a
 * scrollback resend that an in-place reopen never sends — so the tab went blank
 * although the strip said "Scrollback is kept".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { useAppStore } from "@/store/appStore";
import {
  ensureSessionSubscribed,
  setSessionTransportForTest,
  stopSessionSubscription,
  type ProjectedSessionLifecycle,
} from "@/store/sessionBridge";
import {
  FakeSessionTransport,
  connected as connectedLifecycle,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import { mockXtermInstances as xtermInstances } from "@/test/mockXterm";

// The distinctive serialized snapshot the SerializeAddon mock returns, so a test
// can prove whether the fresh xterm replayed the previous instance's local buffer.
const SERIALIZED_SCROLLBACK = "\x1b[32mlocal scrollback snapshot\x1b[0m\r\n";

// Every xterm instance created, in order, with its write() spy — so a test can
// inspect what the fresh (final) instance rendered. The shared mock records each
// constructed instance in `mockXtermInstances`.
vi.mock("@xterm/xterm", async () => (await import("@/test/mockXterm")).createMockXtermModule());
vi.mock("@xterm/addon-fit", () => {
  class M {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
    dispose = vi.fn();
  }
  return { FitAddon: M };
});
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {
    dispose = vi.fn();
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults = vi.fn(() => ({ dispose: vi.fn() }));
    dispose = vi.fn();
  },
}));
// Return the distinctive snapshot so the teardown captures it and any local
// replay is observable on the fresh instance's write spy.
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize = vi.fn(() => SERIALIZED_SCROLLBACK);
    dispose = vi.fn();
  },
}));
vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const mockCreateTerminal = vi.fn().mockResolvedValue("fresh-session");
const mockGetAgentSessionBuffer = vi
  .fn()
  .mockResolvedValue({ data: new Uint8Array(), endOffset: 0, epoch: 1, coming: false });
vi.mock("@/services/api", () => ({
  createTerminal: (...a: unknown[]) => mockCreateTerminal(...a),
  cancelConnecting: vi.fn().mockResolvedValue(undefined),
  sendInput: vi.fn().mockResolvedValue(undefined),
  setSessionLineEnding: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminal: vi.fn().mockResolvedValue(undefined),
  detachPersistentTab: vi.fn().mockResolvedValue(0),
  getAgentSessionBuffer: (...a: unknown[]) => mockGetAgentSessionBuffer(...a),
  replaySessionScrollback: vi
    .fn()
    .mockResolvedValue({ data: new Uint8Array(), endOffset: 0, epoch: 1, coming: false }),
  sessionGetCapabilities: vi.fn().mockResolvedValue({}),
}));

// Capture the live-output callback the terminal subscribes with, keyed by session
// id, so a test can deliver the agent's re-forwarded ring buffer as output.
const outputCallbacks: Record<string, (data: Uint8Array) => void> = {};
const mockSubscribeOutput = vi.fn((sid: string, cb: (data: Uint8Array) => void) => {
  outputCallbacks[sid] = cb;
  return vi.fn();
});
const mockSubscribeExit = vi.fn(() => vi.fn());
vi.mock("@/services/events", () => ({
  terminalDispatcher: {
    init: vi.fn().mockResolvedValue(undefined),
    subscribeOutput: (...a: unknown[]) => mockSubscribeOutput(...(a as [string, () => void])),
    subscribeExit: (...a: unknown[]) => mockSubscribeExit(...(a as [])),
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
let transport: FakeSessionTransport;

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  mockCreateTerminal.mockClear();
  mockCreateTerminal.mockResolvedValue("fresh-session");
  mockGetAgentSessionBuffer.mockClear();
  mockSubscribeOutput.mockClear();
  mockSubscribeExit.mockClear();
  for (const key of Object.keys(outputCallbacks)) delete outputCallbacks[key];
  xtermInstances.length = 0;
  transport = new FakeSessionTransport();
  setSessionTransportForTest(transport);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  stopSessionSubscription();
  setSessionTransportForTest(null);
  vi.useRealTimers();
});

const AGENT_CONFIG = {
  type: "remote-session" as const,
  config: { agentId: "agent-1", sessionType: "serial" },
};
function addAgentTab(sessionId: string): string {
  return useAppStore.getState().addTab("Agent Serial", "remote-session", AGENT_CONFIG, {
    contentType: "terminal",
    sessionId,
  });
}
const mount = (tabId: string, existingSessionId: string) => {
  act(() => {
    root.render(
      <TerminalPortalProvider>
        <Terminal
          tabId={tabId}
          config={AGENT_CONFIG}
          isVisible={true}
          existingSessionId={existingSessionId}
        />
      </TerminalPortalProvider>
    );
  });
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Advance fake time until `cond` holds (bounded), so a loaded runner does not flake. */
async function until(cond: () => boolean) {
  for (let i = 0; i < 100 && !cond(); i++) {
    await act(async () => {
      await wait(10);
    });
  }
}

const write = (instance: { write: { mock: { calls: unknown[][] } } }, data: unknown) =>
  instance.write.mock.calls.filter((call) => call[0] === data).length;

/** A step of the agent's own loop, marked agent-owned as the region projects it. */
const agentStep = (life: ProjectedSessionLifecycle): ProjectedSessionLifecycle => ({
  ...life,
  agentReconnect: true,
});

/** Drive the agent's in-place reopen through the region: Waiting → Connecting →
 * Reconnected, all on the same backend session `S1`. */
async function driveAgentReopen(tabId: string, agentOwned: boolean) {
  const mark = agentOwned ? agentStep : (l: ProjectedSessionLifecycle) => l;
  act(() => {
    transport.setSession(tabId, {
      ...mark(reconnecting({ phase: "waiting", attempt: 0, delayMs: 0 })),
      waitingForDevice: "/dev/ttyUSB0",
      sessionId: "S1",
    });
  });
  await act(async () => {
    await wait(20);
  });
  act(() => {
    transport.setSession(tabId, {
      ...mark(reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 })),
      sessionId: "S1",
    });
  });
  await act(async () => {
    await wait(50);
  });
  act(() => {
    transport.setSession(tabId, { ...connectedLifecycle(), sessionId: "S1" });
  });
  await act(async () => {
    await wait(80);
  });
}

async function mountLive(): Promise<string> {
  const tabId = addAgentTab("S1");
  transport.setSession(tabId, { ...connectedLifecycle(), sessionId: "S1" });
  mount(tabId, "S1");
  await act(async () => {
    await wait(50);
  });
  // The tab is wired to its session (a loaded runner can take a while).
  for (let i = 0; i < 100 && !outputCallbacks["S1"]; i++) {
    await act(async () => {
      await wait(10);
    });
  }
  expect(outputCallbacks["S1"]).toBeDefined();
  // The region client the reconnect observer listens on (in the app the
  // store's startup wiring subscribes it).
  await act(async () => {
    await ensureSessionSubscribed();
  });
  return tabId;
}

describe("Terminal — agent reopens a replugged serial port in place (#7394)", () => {
  it("keeps the terminal and its retry counter across the agent's own loop", async () => {
    const tabId = await mountLive();
    const before = useAppStore.getState().terminalRetryCounters[tabId] ?? 0;
    expect(xtermInstances).toHaveLength(1);
    const term = xtermInstances[0];

    // Output before the unplug: the scrollback the strip promises to keep.
    const marker = new TextEncoder().encode("hello31363\r\n");
    act(() => outputCallbacks["S1"]?.(marker));
    await until(() => write(term, marker) > 0);
    expect(write(term, marker)).toBe(1);

    await driveAgentReopen(tabId, true);

    // Nothing was re-driven: no retry bump, no rebuild, no new session.
    expect(useAppStore.getState().terminalRetryCounters[tabId] ?? 0).toBe(before);
    expect(xtermInstances).toHaveLength(1);
    expect(term.dispose).not.toHaveBeenCalled();
    expect(term.reset).not.toHaveBeenCalled();
    expect(mockCreateTerminal).not.toHaveBeenCalled();
    // The snapshot was never needed: the live xterm still holds the marker.
    expect(write(term, SERIALIZED_SCROLLBACK)).toBe(0);
  });

  it("renders output that arrives right after the reopen, once", async () => {
    const tabId = await mountLive();
    const term = xtermInstances[0];

    await driveAgentReopen(tabId, true);

    // The typed echo right after the reopen comes on the same session.
    const echo = new TextEncoder().encode("back31368\r\n");
    act(() => outputCallbacks["S1"]?.(echo));
    await until(() => write(term, echo) > 0);
    expect(xtermInstances[xtermInstances.length - 1]).toBe(term);
    expect(write(term, echo)).toBe(1);
    // A dim divider marks the reopen, above the device's next output (#7484).
    const dividers = term.writeln.mock.calls
      .map((call, i) => ({
        text: String(call[0]),
        order: term.writeln.mock.invocationCallOrder[i],
      }))
      .filter((c) => c.text.includes("— reconnected "));
    expect(dividers).toHaveLength(1);
    const echoAt = term.write.mock.calls.findIndex((call) => call[0] === echo);
    expect(dividers[0].order).toBeLessThan(term.write.mock.invocationCallOrder[echoAt]);
  });

  it("replays the local scrollback if the tab is rebuilt during the agent's loop", async () => {
    const tabId = await mountLive();
    act(() => {
      transport.setSession(tabId, {
        ...agentStep(reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 })),
        sessionId: "S1",
      });
    });
    await act(async () => {
      await wait(20);
    });
    // Something else rebuilds the terminal (e.g. the user's Reconnect): no
    // server resend comes for an in-place reopen, so the tab's own snapshot is
    // the scrollback.
    act(() => useAppStore.getState().reconnectTerminal(tabId));
    await act(async () => {
      await wait(80);
    });
    const fresh = xtermInstances[xtermInstances.length - 1];
    expect(fresh).not.toBe(xtermInstances[0]);
    expect(write(fresh, SERIALIZED_SCROLLBACK)).toBe(1);
  });

  it("still re-drives a tab whose loop is the desktop's (control)", async () => {
    const tabId = await mountLive();
    const before = useAppStore.getState().terminalRetryCounters[tabId] ?? 0;

    await driveAgentReopen(tabId, false);

    expect(useAppStore.getState().terminalRetryCounters[tabId] ?? 0).toBe(before + 1);
  });
});
