/**
 * Start/reconnect outcome for the tunnel slice (#2169, #6216, #9820).
 *
 * After the projection migration (#2150) `tunnel.start` / `tunnel.reconnect` are
 * fire-and-forget. The outcome must NOT be told on the intent ack (which only
 * confirms the start was *accepted*): a premature "Started" would appear a beat
 * before the real handshake, sometimes just ahead of a failure. No loading
 * toast shows meanwhile: the row says Starting (#9820). Where the row is not on
 * screen (these tests' default), the actual `connected` transition is told as
 * "Started …", and a `→ error` transition as a failure (#2169).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";

import type { IntentAck, ProjectionCacheState } from "@/services/transport";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

const { clientHooks, dispatchMock, toastMock } = vi.hoisted(() => ({
  clientHooks: {
    listener: null as null | ((state: ProjectionCacheState) => void),
  },
  dispatchMock: vi.fn(),
  toastMock: {
    loading: vi.fn(() => "toast-id"),
    success: vi.fn(),
    error: vi.fn(),
    failure: (f: ToastFailure) => failureTo(toastMock.error, f),
    dismiss: vi.fn(),
  },
}));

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
    onChange(listener: (state: ProjectionCacheState) => void) {
      clientHooks.listener = listener;
      return () => {
        clientHooks.listener = null;
      };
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

function makeState(id: string, status: TunnelState["status"], error?: string): TunnelState {
  return {
    tunnelId: id,
    status,
    error,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

function pushView(states: Record<string, TunnelState>, tunnels: TunnelConfig[]): void {
  clientHooks.listener?.({ version: 1, view: { tunnels, states } });
}

const accepted: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };

describe("tunnelSlice — start/reconnect outcome is told on connected, not on ack", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    clientHooks.listener = null;
    vi.clearAllMocks();
    dispatchMock.mockResolvedValue(accepted);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function startFrom(status: TunnelState["status"], error?: string): Promise<TunnelConfig> {
    const t1 = makeTunnel("t1", "db");
    await useAppStore.getState().loadTunnels();
    pushView({ t1: makeState("t1", status, error) }, [t1]);
    return t1;
  }

  // #6028: the row says how it goes on from here.
  it.each(["notReachable", "waiting", "stopping"] as const)(
    "tells nothing more when the start ends as %s",
    async (status) => {
      const t1 = await startFrom("disconnected");
      await useAppStore.getState().startTunnel("t1");
      pushView({ t1: makeState("t1", "connecting") }, [t1]);
      pushView({ t1: makeState("t1", status, "why") }, [t1]);
      pushView({ t1: makeState("t1", "connected") }, [t1]);
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(toastMock.error).not.toHaveBeenCalled();
    }
  );

  it("shows no loading toast and tells the start only once connected", async () => {
    const t1 = await startFrom("disconnected");

    await useAppStore.getState().startTunnel("t1");
    expect(toastMock.loading).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();

    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    expect(toastMock.success).not.toHaveBeenCalled();

    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.success).toHaveBeenCalledWith("Started “db”", expect.anything());
  });

  it("tells the failure when the first connect fails", async () => {
    const t1 = await startFrom("disconnected");

    await useAppStore.getState().startTunnel("t1");
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    pushView({ t1: makeState("t1", "error", "connection refused") }, [t1]);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — connection refused");
  });

  it("tells a reconnect as Restarted once connected", async () => {
    const t1 = await startFrom("connected");

    await useAppStore.getState().reconnectTunnel("t1");
    expect(toastMock.loading).not.toHaveBeenCalled();

    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.success).toHaveBeenCalledWith("Restarted “db”", expect.anything());
  });

  it("does not toast on a later mid-session reconnect blip", async () => {
    const t1 = await startFrom("disconnected");

    await useAppStore.getState().startTunnel("t1");
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.success).toHaveBeenCalledTimes(1);

    // A later disconnect/reconnect the user never initiated is a badge, not a toast.
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("tells a start that fails before its ack arrives (#6216)", async () => {
    const t1 = await startFrom("disconnected");
    dispatchMock.mockImplementationOnce(async () => {
      pushView({ t1: makeState("t1", "connecting") }, [t1]);
      pushView({ t1: makeState("t1", "error", "agent offline") }, [t1]);
      return accepted;
    });

    await useAppStore.getState().startTunnel("t1");

    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — agent offline");
  });

  it("tells the first failure and the Retry's success when the row goes Error then Running (#6216)", async () => {
    const t1 = await startFrom("error", "earlier");
    // The first attempt fails at once: its diffs land before the ack.
    dispatchMock.mockImplementationOnce(async () => {
      pushView({ t1: makeState("t1", "connecting") }, [t1]);
      pushView({ t1: makeState("t1", "error", "refused") }, [t1]);
      return accepted;
    });
    await useAppStore.getState().startTunnel("t1");
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — refused");

    // Retry: this one gets in.
    await useAppStore.getState().startTunnel("t1");
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    pushView({ t1: makeState("t1", "connected") }, [t1]);

    expect(toastMock.success).toHaveBeenCalledWith("Started “db”", expect.anything());
  });

  it("tells a Retry that fails at once with the same error (#6216)", async () => {
    const t1 = await startFrom("error", "refused");

    await useAppStore.getState().startTunnel("t1");
    // The old error does not answer it.
    expect(toastMock.error).not.toHaveBeenCalled();
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    pushView({ t1: makeState("t1", "error", "refused") }, [t1]);

    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — refused");
  });

  it("stops watching a start that changes nothing on the row (#6216)", async () => {
    vi.useFakeTimers();
    try {
      const t1 = await startFrom("waiting", "until 10:00");

      await useAppStore.getState().startTunnel("t1");
      await vi.advanceTimersByTimeAsync(15_000);
      // Started later by itself: not this attempt's outcome.
      pushView({ t1: makeState("t1", "connected") }, [t1]);
      expect(toastMock.success).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps watching while the start is connecting, however long (#6216)", async () => {
    vi.useFakeTimers();
    try {
      const t1 = await startFrom("disconnected");
      await useAppStore.getState().startTunnel("t1");
      pushView({ t1: makeState("t1", "connecting") }, [t1]);
      await vi.advanceTimersByTimeAsync(60_000);
      pushView({ t1: makeState("t1", "connected") }, [t1]);
      expect(toastMock.success).toHaveBeenCalledWith("Started “db”", expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets a pending start when the session re-subscribes", async () => {
    const t1 = await startFrom("disconnected");

    await useAppStore.getState().startTunnel("t1");
    // Re-subscribe before the connect settles: the old session's start is forgotten.
    await useAppStore.getState().loadTunnels();
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
