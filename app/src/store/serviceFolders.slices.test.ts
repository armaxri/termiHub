/**
 * The folders of the tunnel and file-server slices (#9278): the region's
 * folders reach the store, a file without them has none, and each change
 * shows at once, is stored through the kind's intent or command, and comes
 * back to what the backend last said when storing fails.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import type { IntentAck, ProjectionCacheState } from "@/services/transport";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
import type { ListFolder } from "@/types/generated/ListFolder";

const {
  listeners,
  dispatchMock,
  reorderServersMock,
  saveFoldersMock,
  moveMock,
  deleteFolderMock,
  failure,
} = vi.hoisted(() => ({
  listeners: new Map<string, (state: ProjectionCacheState) => void>(),
  dispatchMock: vi.fn(),
  reorderServersMock: vi.fn(),
  saveFoldersMock: vi.fn(),
  moveMock: vi.fn(),
  deleteFolderMock: vi.fn(),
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
  return {
    ...actual,
    reorderEmbeddedServers: reorderServersMock,
    saveEmbeddedServerFolders: saveFoldersMock,
    moveEmbeddedServersToFolder: moveMock,
    deleteEmbeddedServerFolder: deleteFolderMock,
  };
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

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  listeners.clear();
  vi.clearAllMocks();
});

const folder = (id: string, name: string, parentId: string | null = null): ListFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});
const tunnelFolders = () => useAppStore.getState().tunnelFolders;
const serverFolders = () => useAppStore.getState().embeddedServerFolders;
const folderOf = (id: string) => useAppStore.getState().tunnels.find((t) => t.id === id)?.folderId;

describe("the tunnels' folders (#9278)", () => {
  it("come from the region; a file from before folders has none", async () => {
    await useAppStore.getState().loadTunnels();
    const push = listeners.get("tunnels")!;
    push({ version: 1, view: { tunnels: [tunnel("a", "A")], states: {} } });
    expect(tunnelFolders()).toEqual([]);
    push({ version: 2, view: { tunnels: [], states: {}, folders: [folder("f", "Lab")] } });
    expect(tunnelFolders()).toEqual([folder("f", "Lab")]);
  });

  it("a new folder shows at once and is stored with the whole list", async () => {
    dispatchMock.mockResolvedValue(accepted);
    const id = await useAppStore.getState().tunnelFolderActions.add("Lab", null);
    expect(tunnelFolders()).toEqual([folder(id, "Lab")]);
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "tunnel.saveFolders",
        payload: { folders: [folder(id, "Lab")] },
      })
    );
  });

  it("moves a tunnel into a folder through its intent", async () => {
    dispatchMock.mockResolvedValue(accepted);
    useAppStore.setState({ tunnels: [tunnel("a", "A")], tunnelFolders: [folder("f", "Lab")] });
    useAppStore.getState().tunnelFolderActions.moveItemsToFolder(["a"], "f");
    expect(folderOf("a")).toBe("f");
    await vi.waitFor(() =>
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "tunnel.moveToFolder",
          payload: { ids: ["a"], folderId: "f" },
        })
      )
    );
  });

  it("puts back what the backend last said, and says why, when storing is refused", async () => {
    await useAppStore.getState().loadTunnels();
    listeners.get("tunnels")!({
      version: 1,
      view: { tunnels: [tunnel("a", "A")], states: {}, folders: [folder("f", "Lab")] },
    });
    dispatchMock.mockResolvedValue({
      ...accepted,
      status: "rejected",
      error: { code: "save_failed", message: "disk full" },
    });
    useAppStore.getState().tunnelFolderActions.update(folder("f", "Renamed"));
    expect(tunnelFolders()[0].name).toBe("Renamed");
    await vi.waitFor(() => expect(tunnelFolders()[0].name).toBe("Lab"));
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't rename folder “Renamed”" })
    );
  });
});

describe("the tunnels' folders are removed and sorted through their intents (#9278)", () => {
  it("a removed folder goes through tunnel.deleteFolder", async () => {
    dispatchMock.mockResolvedValue(accepted);
    await useAppStore.getState().loadTunnels();
    listeners.get("tunnels")!({
      version: 1,
      view: { tunnels: [tunnel("a", "A")], states: {}, folders: [folder("f", "Lab")] },
    });
    await useAppStore.getState().tunnelFolderActions.remove("f");
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "tunnel.deleteFolder", payload: { id: "f" } })
    );
  });

  it("a refused folder removal reaches the caller", async () => {
    dispatchMock.mockResolvedValue({
      ...accepted,
      status: "rejected",
      error: { code: "delete_failed", message: "in use" },
    });
    await expect(useAppStore.getState().tunnelFolderActions.remove("f")).rejects.toThrow("in use");
  });

  it("sort by name stores the new order through tunnel.reorder", async () => {
    dispatchMock.mockResolvedValue(accepted);
    useAppStore.setState({ tunnels: [tunnel("b", "Beta"), tunnel("a", "Alpha")] });
    useAppStore.getState().tunnelFolderActions.sortByName(null);
    expect(useAppStore.getState().tunnels.map((t) => t.id)).toEqual(["a", "b"]);
    await vi.waitFor(() =>
      expect(dispatchMock).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "tunnel.reorder", payload: { ids: ["a", "b"] } })
      )
    );
  });
});

describe("the file servers' folders (#9278)", () => {
  it("a new folder gets a file-server folder id and is stored with the whole list", async () => {
    saveFoldersMock.mockResolvedValue(undefined);
    const id = await useAppStore.getState().embeddedServerFolderActions.add("Lab", null);
    expect(id).toMatch(/^server-folder/);
    expect(serverFolders()).toEqual([folder(id, "Lab")]);
    expect(saveFoldersMock).toHaveBeenCalledWith([folder(id, "Lab")]);
  });

  it("a folder that cannot be stored before the region spoke stays shown, and says why", async () => {
    saveFoldersMock.mockRejectedValueOnce(new Error("disk full"));
    const id = await useAppStore.getState().embeddedServerFolderActions.add("Lab", null);
    // Nothing to put back: the backend has not said anything yet.
    expect(serverFolders()).toEqual([folder(id, "Lab")]);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't create folder “Lab”" })
    );
  });

  it("a removed folder goes through its command, then shows what the backend last said", async () => {
    await useAppStore.getState().loadEmbeddedServers();
    listeners.get("services")!({
      version: 1,
      view: { servers: [server("w", "Web")], states: {}, folders: [] },
    });
    useAppStore.setState({ embeddedServerFolders: [folder("f", "Lab")] });
    deleteFolderMock.mockResolvedValue(undefined);
    await useAppStore.getState().embeddedServerFolderActions.remove("f");
    expect(deleteFolderMock).toHaveBeenCalledWith("f");
    expect(serverFolders()).toEqual([]);
  });

  it("sort by name stores the new order through its command", async () => {
    saveFoldersMock.mockResolvedValue(undefined);
    reorderServersMock.mockResolvedValue(undefined);
    useAppStore.setState({ embeddedServers: [server("m", "Media"), server("d", "Docs")] });
    useAppStore.getState().embeddedServerFolderActions.sortByName(null);
    expect(useAppStore.getState().embeddedServers.map((s) => s.id)).toEqual(["d", "m"]);
    expect(reorderServersMock).toHaveBeenCalledWith(["d", "m"]);
  });

  it("come from the region and are stored through their commands", async () => {
    await useAppStore.getState().loadEmbeddedServers();
    listeners.get("services")!({
      version: 1,
      view: { servers: [server("w", "Web")], states: {}, folders: [folder("f", "Lab")] },
    });
    expect(serverFolders()).toEqual([folder("f", "Lab")]);

    saveFoldersMock.mockResolvedValue(undefined);
    useAppStore.getState().embeddedServerFolderActions.toggle("f");
    expect(serverFolders()[0].isExpanded).toBe(false);
    expect(saveFoldersMock).toHaveBeenCalledWith([{ ...folder("f", "Lab"), isExpanded: false }]);

    moveMock.mockRejectedValueOnce(new Error("disk full"));
    useAppStore.getState().embeddedServerFolderActions.moveItemsToFolder(["w"], "f");
    expect(moveMock).toHaveBeenCalledWith(["w"], "f");
    await vi.waitFor(() =>
      expect(useAppStore.getState().embeddedServers[0].folderId ?? null).toBeNull()
    );
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't move “Web”" }));
  });
});
