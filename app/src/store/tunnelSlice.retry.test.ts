/**
 * The Retry button of every tunnel failure toast tries the same action again.
 *
 * Each tunnel action that fails (delete, start, stop, restart, retry-now,
 * check again, keep running, and the Undo of a delete) shows a failure toast
 * with a Retry. These tests press that Retry and pin that it re-sends the same
 * intent for the same tunnel, and that a retry that works raises no new
 * failure toast.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import type { IntentAck } from "@/services/transport";
import type { TunnelConfig } from "@/types/tunnel";

const { dispatchMock, failures, toastMock } = vi.hoisted(() => {
  const failures: { title: string; retry?: () => void }[] = [];
  return {
    dispatchMock: vi.fn(),
    failures,
    toastMock: {
      loading: vi.fn(() => "toast-id"),
      success: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      failure: vi.fn((f: { title: string; retry?: () => void }) => {
        failures.push(f);
        return "failure-id";
      }),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/transport", () => ({
  createTransport: () => ({ dispatch: dispatchMock, subscribe: vi.fn(), resync: vi.fn() }),
  newClientId: () => "client-test",
  newIntentId: () => "intent-test",
  ProjectionClient: class {
    onChange() {
      return () => {};
    }
    async start() {}
    stop() {}
  },
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: toastMock };
});

import { useAppStore } from "./appStore";

const ACCEPTED: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };
const REJECTED: IntentAck = {
  intentId: "intent-test",
  status: "rejected",
  error: { code: "boom", message: "backend refused" },
  produced: [],
};

function makeTunnel(id: string, name: string): TunnelConfig {
  return {
    id,
    name,
    sshConnectionId: "conn-1",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

/** The intents sent so far, as `[kind, payload]`. */
function sent(): [string, unknown][] {
  return dispatchMock.mock.calls.map((c) => {
    const intent = c[0] as { kind: string; payload: unknown };
    return [intent.kind, intent.payload];
  });
}

/** The single failure toast raised so far, with its Retry. */
function onlyFailure(): { title: string; retry: () => void } {
  expect(failures).toHaveLength(1);
  const [failure] = failures;
  expect(failure.retry).toBeTypeOf("function");
  return failure as { title: string; retry: () => void };
}

describe("tunnelSlice — failure toast Retry re-sends the action", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ tunnels: [makeTunnel("tun-1", "Web")] });
    vi.clearAllMocks();
    failures.length = 0;
    dispatchMock.mockResolvedValue(ACCEPTED);
  });

  type Case = {
    name: string;
    run: () => Promise<void>;
    kind: string;
    payload: unknown;
    title: string;
  };
  const cases: Case[] = [
    {
      name: "delete",
      run: () => useAppStore.getState().deleteTunnel("tun-1"),
      kind: "tunnel.remove",
      payload: { id: "tun-1" },
      title: "Couldn't delete “Web”",
    },
    {
      name: "start",
      run: () => useAppStore.getState().startTunnel("tun-1"),
      kind: "tunnel.start",
      payload: { id: "tun-1" },
      title: "Couldn't start “Web”",
    },
    {
      name: "stop",
      run: () => useAppStore.getState().stopTunnel("tun-1"),
      kind: "tunnel.stop",
      payload: { id: "tun-1" },
      title: "Couldn't stop “Web”",
    },
    {
      name: "restart",
      run: () => useAppStore.getState().reconnectTunnel("tun-1"),
      kind: "tunnel.reconnect",
      payload: { id: "tun-1" },
      title: "Couldn't reconnect “Web”",
    },
    {
      name: "retry now",
      run: () => useAppStore.getState().retryTunnelNow("tun-1"),
      kind: "tunnel.reconnect",
      payload: { id: "tun-1" },
      title: "Couldn't reconnect “Web”",
    },
    {
      name: "check again",
      run: () => useAppStore.getState().checkTunnelsAgain(),
      kind: "tunnel.checkAgain",
      payload: {},
      title: "Couldn't check tunnels again",
    },
    {
      name: "keep running",
      run: () => useAppStore.getState().keepTunnelRunning("tun-1"),
      kind: "tunnel.keepRunning",
      payload: { id: "tun-1" },
      title: "Couldn't keep the tunnel running",
    },
  ];

  it.each(cases)("$name: Retry sends the same intent again", async (c) => {
    dispatchMock.mockResolvedValueOnce(REJECTED);
    await expect(c.run()).rejects.toThrow("backend refused");

    const failure = onlyFailure();
    expect(failure.title).toBe(c.title);
    expect(sent()).toEqual([[c.kind, c.payload]]);

    failure.retry();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual([c.kind, c.payload]);
    // The retry worked: no second failure toast.
    await Promise.resolve();
    expect(failures).toHaveLength(1);
  });

  it("a Retry that fails again shows a fresh failure with its own Retry", async () => {
    dispatchMock.mockResolvedValueOnce(REJECTED).mockResolvedValueOnce(REJECTED);
    await expect(useAppStore.getState().stopTunnel("tun-1")).rejects.toThrow();

    onlyFailure().retry();
    await vi.waitFor(() => expect(failures).toHaveLength(2));
    expect(failures[1].title).toBe("Couldn't stop “Web”");
    expect(failures[1].retry).toBeTypeOf("function");
  });

  it("Undo of a delete that fails to restore offers a Retry that restores it", async () => {
    await useAppStore.getState().deleteTunnel("tun-1", { undoable: true });
    const opts = toastMock.info.mock.calls[0] as unknown as [
      string,
      { action: { onClick: () => void } },
    ];
    dispatchMock.mockClear();
    dispatchMock.mockResolvedValueOnce(REJECTED);

    opts[1].action.onClick();
    await vi.waitFor(() => expect(failures).toHaveLength(1));
    const failure = onlyFailure();
    expect(failure.title).toBe("Couldn't restore “Web”");

    failure.retry();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(["tunnel.create", makeTunnel("tun-1", "Web")]);
    await Promise.resolve();
    expect(failures).toHaveLength(1);
  });
});
