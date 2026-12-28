/**
 * The bulk deletes of the tunnel and file-server slices (#9698, #9706):
 * `deleteTunnels` and `deleteEmbeddedServers` delete each selected service in
 * turn under one "Deleting …" toast, offer one Undo that brings back all of
 * them (and starts again what ran), and on a failure stop there, tell it the
 * kind's way and keep the Undo for what already went.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";

import type { IntentAck } from "@/services/transport";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";

const { dispatchMock, failureMock, logMock } = vi.hoisted(() => ({
  dispatchMock: vi.fn(),
  failureMock: vi.fn(),
  logMock: vi.fn(),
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

vi.mock("@/services/embeddedServerApi", async () => {
  const actual = await vi.importActual<typeof import("@/services/embeddedServerApi")>(
    "@/services/embeddedServerApi"
  );
  return {
    ...actual,
    deleteEmbeddedServer: vi.fn(() => Promise.resolve()),
    restoreEmbeddedServer: vi.fn(() => Promise.resolve()),
    startEmbeddedServer: vi.fn(() => Promise.resolve()),
  };
});

vi.mock("@/utils/frontendLog", async () => {
  const actual = await vi.importActual<typeof import("@/utils/frontendLog")>("@/utils/frontendLog");
  return { ...actual, frontendLog: logMock };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      loading: vi.fn(() => "toast-id"),
      success: vi.fn(),
      info: vi.fn(() => "undo-toast-id"),
      error: vi.fn(),
      failure: (f: ToastFailure) => failureMock(f),
      dismiss: vi.fn(),
    },
  };
});

import { useAppStore } from "./appStore";
import { toast } from "@/components/ui";
import {
  deleteEmbeddedServer as apiDeleteEmbeddedServer,
  restoreEmbeddedServer as apiRestoreEmbeddedServer,
  startEmbeddedServer as apiStartEmbeddedServer,
} from "@/services/embeddedServerApi";

const ACCEPTED: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };
const rejected = (message: string): IntentAck => ({
  intentId: "intent-test",
  status: "rejected",
  error: { code: "delete_failed", message },
});

function tunnel(id: string, name: string): TunnelConfig {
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

function server(id: string, name: string): EmbeddedServerConfig {
  return {
    id,
    name,
    serverType: "http",
    rootDirectory: "/srv",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
  };
}

function running(id: string): ServerState {
  return {
    serverId: id,
    status: "running",
    stats: { activeConnections: 0, totalConnections: 0, bytesSent: 0, bytesReceived: 0 },
  };
}

/** The intents dispatched so far, as `kind:id`. */
const intents = () =>
  dispatchMock.mock.calls.map((c) => {
    const intent = c[0] as { kind: string; payload: { id: string } };
    return `${intent.kind}:${intent.payload.id}`;
  });

/** The Undo of the Undo toast the bulk delete raised. */
function undoOf(call = 0): { message: string; id?: string | number; undo: () => void } {
  const [message, opts] = vi.mocked(toast.info).mock.calls[call] as unknown as [
    string,
    { id?: string | number; action: { label: string; onClick: () => void } },
  ];
  expect(opts.action.label).toBe("Undo");
  return { message, id: opts.id, undo: opts.action.onClick };
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  dispatchMock.mockResolvedValue(ACCEPTED);
});

describe("deleteTunnels (#9698)", () => {
  beforeEach(() => {
    useAppStore.setState({
      tunnels: [tunnel("t1", "Web"), tunnel("t2", "Db"), tunnel("t3", "Mail")],
    });
  });

  it("deletes each in turn under one toast, whose one Undo brings all back", async () => {
    useAppStore.setState({
      tunnelStates: {
        t2: {
          tunnelId: "t2",
          status: "connected",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
        },
      },
    });
    await useAppStore.getState().deleteTunnels(["t1", "t2"]);

    expect(toast.loading).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.loading).mock.calls[0][0]).toMatch(/^Deleting 2 .*tunnels…$/);
    expect(intents()).toEqual(["tunnel.remove:t1", "tunnel.remove:t2"]);

    const { message, id, undo } = undoOf();
    expect(message).toMatch(/^Deleted 2 .*tunnels$/);
    // The "Deleting …" toast turns into the Undo toast.
    expect(id).toBe("toast-id");
    expect(failureMock).not.toHaveBeenCalled();

    dispatchMock.mockClear();
    undo();
    // Back in the reverse order they went; the one that ran starts again.
    await vi.waitFor(() => expect(dispatchMock).toHaveBeenCalledTimes(3));
    expect(intents()).toEqual(["tunnel.restore:t2", "tunnel.start:t2", "tunnel.restore:t1"]);
  });

  it("one selected tunnel goes the way one delete does", async () => {
    await useAppStore.getState().deleteTunnels(["t3"]);
    expect(toast.loading).toHaveBeenCalledWith("Deleting Mail…");
    expect(undoOf().message).toBe("Deleted Mail");
  });

  it("does nothing for an empty selection", async () => {
    await useAppStore.getState().deleteTunnels([]);
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(toast.loading).not.toHaveBeenCalled();
  });

  it("stops at a failure, names it, and its Retry deletes only what is left", async () => {
    dispatchMock
      .mockResolvedValueOnce(ACCEPTED)
      .mockResolvedValueOnce(rejected("busy"))
      .mockResolvedValue(ACCEPTED);

    await expect(useAppStore.getState().deleteTunnels(["t1", "t2", "t3"])).rejects.toThrow("busy");

    // t3 was never tried once t2 failed.
    expect(intents()).toEqual(["tunnel.remove:t1", "tunnel.remove:t2"]);
    expect(failureMock).toHaveBeenCalledTimes(1);
    const failure = failureMock.mock.calls[0][0] as ToastFailure;
    expect(failure.title).toBe("Couldn't delete “Db”");
    expect(failure.id).toBe("toast-id");

    // The Undo still covers what went, in a toast of its own.
    const { message, id } = undoOf();
    expect(message).toBe("Deleted Web");
    expect(id).toBeUndefined();

    dispatchMock.mockClear();
    failure.retry!();
    await vi.waitFor(() => expect(dispatchMock).toHaveBeenCalledTimes(2));
    expect(intents()).toEqual(["tunnel.remove:t2", "tunnel.remove:t3"]);
  });
});

describe("deleteEmbeddedServers (#9698)", () => {
  beforeEach(() => {
    useAppStore.setState({
      embeddedServers: [server("s1", "Docs"), server("s2", "Media"), server("s3", "Logs")],
      embeddedServerStates: { s1: running("s1") },
    });
  });

  it("deletes each in turn, and one Undo restores all and restarts what ran", async () => {
    await useAppStore.getState().deleteEmbeddedServers(["s1", "s2"]);

    expect(vi.mocked(apiDeleteEmbeddedServer).mock.calls).toEqual([["s1"], ["s2"]]);
    expect(vi.mocked(toast.loading).mock.calls[0][0]).toMatch(/^Deleting 2 .*file servers…$/);
    const { message, undo } = undoOf();
    expect(message).toMatch(/^Deleted 2 .*file servers$/);
    expect(toast.dismiss).not.toHaveBeenCalled();

    undo();
    await vi.waitFor(() => expect(apiStartEmbeddedServer).toHaveBeenCalledWith("s1"));
    expect(vi.mocked(apiRestoreEmbeddedServer).mock.calls).toEqual([["s2"], ["s1"]]);
    expect(apiStartEmbeddedServer).toHaveBeenCalledTimes(1);
  });

  it("on a failure drops its toast, logs which server failed, and rejects", async () => {
    vi.mocked(apiDeleteEmbeddedServer)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("locked"));

    await expect(useAppStore.getState().deleteEmbeddedServers(["s1", "s2", "s3"])).rejects.toThrow(
      "locked"
    );

    expect(vi.mocked(apiDeleteEmbeddedServer).mock.calls).toEqual([["s1"], ["s2"]]);
    expect(toast.dismiss).toHaveBeenCalledWith("toast-id");
    expect(logMock).toHaveBeenCalledWith(
      "embedded_server",
      "Failed to delete embedded server s2: locked"
    );
    // The caller tells the failure; the Undo still covers the one that went.
    expect(failureMock).not.toHaveBeenCalled();
    expect(undoOf().message).toBe("Deleted Docs");
  });

  it("a server whose restart fails after the Undo says so on its row", async () => {
    vi.mocked(apiStartEmbeddedServer).mockRejectedValueOnce(new Error("port in use"));
    await useAppStore.getState().deleteEmbeddedServers(["s1"]);

    undoOf().undo();
    await vi.waitFor(() => expect(failureMock).toHaveBeenCalledTimes(1));
    const failure = failureMock.mock.calls[0][0] as ToastFailure;
    expect(failure.title).toBe("Couldn't start “Docs”");
    expect(logMock).toHaveBeenCalledWith(
      "embedded_server",
      "Failed to start embedded server s1: port in use"
    );
  });
});
