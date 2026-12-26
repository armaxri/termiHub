/**
 * The tunnel and file-server slices in the user's order (#9278): a list the
 * user never ordered shows by name, as it always did; an ordered one keeps the
 * stored order; a move shows at once, is stored through the kind's backend
 * call, and comes back when storing fails.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import type { IntentAck, ProjectionCacheState } from "@/services/transport";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";

const { listeners, dispatchMock, reorderServersMock, failure } = vi.hoisted(() => ({
  listeners: new Map<string, (state: ProjectionCacheState) => void>(),
  dispatchMock: vi.fn(),
  reorderServersMock: vi.fn(),
  failure: vi.fn(),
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
    constructor(
      _transport: unknown,
      private region: string
    ) {}
    onChange(listener: (state: ProjectionCacheState) => void) {
      listeners.set(this.region, listener);
      return () => listeners.delete(this.region);
    }
    async start() {}
    stop() {}
  },
}));

vi.mock("@/services/embeddedServerApi", async () => {
  const actual = await vi.importActual<typeof import("@/services/embeddedServerApi")>(
    "@/services/embeddedServerApi"
  );
  return { ...actual, reorderEmbeddedServers: reorderServersMock };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { loading: vi.fn(() => "toast-id"), success: vi.fn(), dismiss: vi.fn(), failure },
  };
});

import { useAppStore } from "./appStore";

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

const accepted: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };
const tunnelIds = () => useAppStore.getState().tunnels.map((t) => t.id);
const serverIds = () => useAppStore.getState().embeddedServers.map((s) => s.id);

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  listeners.clear();
  vi.clearAllMocks();
});

describe("the tunnels in the user's order (#9278)", () => {
  it("shows a list the user never ordered by name, and an ordered one as stored", async () => {
    await useAppStore.getState().loadTunnels();
    const push = listeners.get("tunnels")!;
    const list = [tunnel("z", "Zulu"), tunnel("b", "build 10"), tunnel("a", "build 2")];
    push({ version: 1, view: { tunnels: list, states: {} } });
    expect(tunnelIds()).toEqual(["a", "b", "z"]);
    push({ version: 2, view: { tunnels: list, states: {}, userOrder: true } });
    expect(tunnelIds()).toEqual(["z", "b", "a"]);
  });

  it("stores a move as the full id order, shown at once", async () => {
    dispatchMock.mockResolvedValue(accepted);
    useAppStore.setState({ tunnels: [tunnel("a", "A"), tunnel("b", "B"), tunnel("c", "C")] });
    const done = useAppStore.getState().reorderTunnels(0, 2);
    expect(tunnelIds()).toEqual(["b", "c", "a"]);
    await done;
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "tunnel.reorder", payload: { ids: ["b", "c", "a"] } })
    );
  });

  it("puts the old order back and says why when storing is refused", async () => {
    dispatchMock.mockResolvedValue({
      ...accepted,
      status: "rejected",
      error: { code: "save_failed", message: "disk full" },
    });
    useAppStore.setState({ tunnels: [tunnel("a", "A"), tunnel("b", "B")] });
    await useAppStore.getState().reorderTunnels(0, 1);
    expect(tunnelIds()).toEqual(["a", "b"]);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't save the tunnel order" })
    );
  });
});

describe("the file servers in the user's order (#9278)", () => {
  it("shows a list the user never ordered by name, and an ordered one as stored", async () => {
    await useAppStore.getState().loadEmbeddedServers();
    const push = listeners.get("services")!;
    const list = [server("w", "Web"), server("d", "Docs")];
    push({ version: 1, view: { servers: list, states: {} } });
    expect(serverIds()).toEqual(["d", "w"]);
    push({ version: 2, view: { servers: list, states: {}, userOrder: true } });
    expect(serverIds()).toEqual(["w", "d"]);
  });

  it("stores a move through its command, and undoes it when that fails", async () => {
    reorderServersMock.mockResolvedValueOnce(undefined);
    useAppStore.setState({ embeddedServers: [server("a", "A"), server("b", "B")] });
    await useAppStore.getState().reorderEmbeddedServers(1, 0);
    expect(reorderServersMock).toHaveBeenCalledWith(["b", "a"]);
    expect(serverIds()).toEqual(["b", "a"]);

    reorderServersMock.mockRejectedValueOnce(new Error("disk full"));
    await useAppStore.getState().reorderEmbeddedServers(1, 0);
    expect(serverIds()).toEqual(["b", "a"]);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't save the file server order" })
    );
  });
});
