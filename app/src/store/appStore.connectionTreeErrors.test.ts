/**
 * Error, rejection, and guard branches of the connection-tree slice
 * (`connectionTreeSlice.ts`) — the paths the happy-path lifecycle tests
 * (`appStore.connectionsMutationCut`, `appStore.connectionMutationAtomicity`,
 * `appStore.feedback`) do not reach: every persist-command rejection (both its
 * `Error.message` and its non-Error `String(err)` guard), the early-return
 * guards (unknown id / same-source / empty batch), and the referential-sweep
 * plural-tunnel toast.
 *
 * These drive the real `appStore` actions against the region harness (the
 * faithful stand-in for the server-side fold) with the `@/services/storage` /
 * `@/services/api` commands mocked to reject, then assert the user-facing
 * feedback (`toast.error` / `toast.info`) and the logged diagnostic.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    failure: vi.fn((f: ToastFailure) => failureTo(toastMock.error, f)),
    info: vi.fn(),
    loading: vi.fn(() => "toast-id"),
    promise: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/ui", () => ({ toast: toastMock }));

// Keep every real frontendLog export intact and spy only on `frontendLog`, so the
// log-only error branch (`reloadConnectionsFromBackend`) can be asserted without
// breaking the many other appStore consumers of this module.
vi.mock("@/utils/frontendLog", async (orig) => ({
  ...(await orig<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
}));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  persistDuplicate: vi.fn((c: { id: string }) => Promise.resolve({ id: c.id, secrets: "none" })),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  reorderConnections: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  saveConnectionToFile: vi.fn((c: unknown) => Promise.resolve(c)),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  getConnectionTypes: vi.fn(() => Promise.resolve([])),
}));

import { useAppStore } from "./appStore";
import {
  persistConnection,
  persistDuplicate,
  removeConnection,
  persistFolder,
  removeFolder,
  reorderConnections as persistConnectionOrder,
  moveConnectionToFile as apiMoveConnectionToFile,
  saveConnectionToFile as apiSaveConnectionToFile,
  reloadExternalConnections as apiReloadExternalConnections,
  loadConnections,
} from "@/services/storage";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { frontendLog } from "@/utils/frontendLog";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import type { TunnelConfig } from "@/types/tunnel";

setupConnectionsRegion();

const mockLog = vi.mocked(frontendLog);

function makeConnection(overrides: Partial<SavedConnection> = {}): SavedConnection {
  return {
    id: "conn-1",
    name: "prod-gateway",
    config: { type: "ssh", config: { host: "h", port: 22 } } as never,
    folderId: null,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<ConnectionFolder> = {}): ConnectionFolder {
  return {
    id: "folder-1",
    name: "servers",
    parentId: null,
    isExpanded: true,
    ...overrides,
  };
}

function makeTunnel(id: string, sshConnectionId: string): TunnelConfig {
  return {
    id,
    name: `Tunnel ${id}`,
    sshConnectionId,
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

/**
 * Flush the fire-and-forget persist/remove promise chains — a macrotask, so the
 * chain settles however many awaits it takes (the persist-confirmed overlay
 * waits for a region catch-up before the caller's toast runs, #2831).
 */
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("connectionTree — reloadExternalConnections error branch", () => {
  it("logs + toasts (Error.message) when the reload rejects", async () => {
    vi.mocked(apiReloadExternalConnections).mockRejectedValueOnce(new Error("bad file"));

    await useAppStore.getState().reloadExternalConnections();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't reload external connections — bad file"),
      { id: "reload-external-connections-error" }
    );
    expect(mockLog).toHaveBeenCalledWith(
      "app_store",
      expect.stringContaining("Failed to reload external connections: bad file")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    vi.mocked(apiReloadExternalConnections).mockRejectedValueOnce("kaput");

    await useAppStore.getState().reloadExternalConnections();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't reload external connections — kaput"),
      { id: "reload-external-connections-error" }
    );
  });
});

describe("connectionTree — reloadConnectionsFromBackend error branch", () => {
  it("logs the failure (Error.message) when the reload rejects", async () => {
    vi.mocked(loadConnections).mockRejectedValueOnce(new Error("io error"));

    useAppStore.getState().reloadConnectionsFromBackend();
    await flush();

    expect(mockLog).toHaveBeenCalledWith(
      "app_store",
      expect.stringContaining("focus reload failed: io error")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    vi.mocked(loadConnections).mockRejectedValueOnce("io string");

    useAppStore.getState().reloadConnectionsFromBackend();
    await flush();

    expect(mockLog).toHaveBeenCalledWith(
      "app_store",
      expect.stringContaining("focus reload failed: io string")
    );
  });
});

describe("connectionTree — toggleFolder guard + error branch", () => {
  it("is a no-op for an unknown folder id (no persist)", () => {
    useAppStore.getState().toggleFolder("does-not-exist");
    expect(vi.mocked(persistFolder)).not.toHaveBeenCalled();
  });

  it("toasts (Error.message) when the folder-toggle persist rejects", async () => {
    seedConnectionsRegion({ folders: [makeFolder()] });
    vi.mocked(persistFolder).mockRejectedValueOnce(new Error("locked"));

    useAppStore.getState().toggleFolder("folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save folder state — locked")
    );
  });

  it("stringifies a non-Error rejection on folder toggle (String(err) branch)", async () => {
    seedConnectionsRegion({ folders: [makeFolder()] });
    vi.mocked(persistFolder).mockRejectedValueOnce("locked-str");

    useAppStore.getState().toggleFolder("folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save folder state — locked-str")
    );
  });
});

describe("connectionTree — addConnection error branch", () => {
  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce("no space");

    useAppStore.getState().addConnection(makeConnection());
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save “prod-gateway” — no space")
    );
  });
});

describe("connectionTree — bulkAddConnections guard + toasts", () => {
  it("is a no-op for an empty batch", () => {
    useAppStore.getState().bulkAddConnections([]);
    expect(vi.mocked(persistConnection)).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("uses the singular noun when importing exactly one connection", async () => {
    useAppStore.getState().bulkAddConnections([makeConnection()]);
    await flush();
    expect(toastMock.success).toHaveBeenCalledWith(
      "Imported 1 connection into Connections",
      expect.objectContaining({ testId: "connection-import-result-toast" })
    );
  });

  it("reports a partial import as one result: how many of how many, and which failed (#7197)", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("dup"));
    useAppStore
      .getState()
      .bulkAddConnections([
        makeConnection({ id: "a", name: "web1" }),
        makeConnection({ id: "b", name: "db" }),
      ]);
    await flush();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(toastMock.error).toHaveBeenCalledWith(
      "Imported 1 of 2 connections into Connections — 1 couldn't be saved: web1 (dup)"
    );
    // No success toast contradicts it.
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("leads a partial import with Retry, keeping Undo and Show (#7197, #9021)", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("dup"));
    useAppStore
      .getState()
      .bulkAddConnections([
        makeConnection({ id: "a", name: "web1" }),
        makeConnection({ id: "b", name: "db" }),
      ]);
    await flush();
    const failure = toastMock.failure.mock.calls[0][0];
    expect(failure.action?.label).toBe("Retry 1");
    expect(failure.cancel?.label).toBe("Undo");
    expect(failure.link?.label).toBe("Show");
    expect(failure.testId).toBe("connection-import-result-toast");
  });

  it("names the one connection of a failed import, with the reason (#7197)", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce("dup-str");
    useAppStore.getState().bulkAddConnections([makeConnection({ id: "a", name: "web1" })]);
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't import “web1” — dup-str");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("counts and names every connection of an import where none was saved (#7197)", async () => {
    vi.mocked(persistConnection)
      .mockRejectedValueOnce(new Error("read-only"))
      .mockRejectedValueOnce(new Error("read-only"));
    useAppStore
      .getState()
      .bulkAddConnections([
        makeConnection({ id: "a", name: "web1" }),
        makeConnection({ id: "b", name: "db" }),
      ]);
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith(
      "Couldn't import 2 connections — web1, db (read-only)"
    );
  });
});

describe("connectionTree — updateConnection error branch", () => {
  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistConnection).mockRejectedValueOnce("read-only");

    useAppStore.getState().updateConnection(makeConnection({ name: "renamed" }));
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save “renamed” — read-only")
    );
  });
});

describe("connectionTree — deleteConnection guard + error branches", () => {
  it("deletes an id not captured in the region and reports the generic name", async () => {
    // No matching connection in the region → the `conn ?` guard takes its else
    // branch (plain remove, no rollback capture) and the success toast + error
    // toast fall back to "connection" via `conn?.name ?? "connection"`.
    useAppStore.getState().deleteConnection("ghost");
    await flush();

    expect(vi.mocked(removeConnection)).toHaveBeenCalledWith("ghost", undefined);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("stringifies a non-Error rejection with the generic name (String(err) branch)", async () => {
    vi.mocked(removeConnection).mockRejectedValueOnce("busy");

    useAppStore.getState().deleteConnection("ghost");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't delete the connection — busy")
    );
  });

  it("leaves tunnels referencing the deleted connection to the backend cascade (#2850)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    useAppStore.setState({
      tunnels: [makeTunnel("t1", "conn-1"), makeTunnel("t2", "conn-1")],
    });

    useAppStore.getState().deleteConnection("conn-1");
    await flush();

    // The backend stops them and projects `missingConnection`; the client raises
    // no toast of its own and keeps the projected list untouched.
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(useAppStore.getState().tunnels).toHaveLength(2);
  });
});

describe("connectionTree — bulkDeleteConnections error branch", () => {
  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(removeConnection).mockRejectedValueOnce("locked");

    useAppStore.getState().bulkDeleteConnections(["conn-1"]);
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't delete connections")
    );
  });
});

describe("connectionTree — addFolder error branch", () => {
  it("toasts (Error.message) when the folder persist rejects", async () => {
    vi.mocked(persistFolder).mockRejectedValueOnce(new Error("io"));
    useAppStore.getState().addFolder(makeFolder());
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't create folder “servers” — io")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    vi.mocked(persistFolder).mockRejectedValueOnce("io-str");
    useAppStore.getState().addFolder(makeFolder());
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't create folder “servers” — io-str")
    );
  });
});

describe("connectionTree — deleteFolder error branch", () => {
  it("toasts (Error.message) when the folder delete rejects", async () => {
    seedConnectionsRegion({ folders: [makeFolder()] });
    vi.mocked(removeFolder).mockRejectedValueOnce(new Error("busy"));
    useAppStore.getState().deleteFolder("folder-1");
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't delete folder — busy")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ folders: [makeFolder()] });
    vi.mocked(removeFolder).mockRejectedValueOnce("busy-str");
    useAppStore.getState().deleteFolder("folder-1");
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't delete folder — busy-str")
    );
  });
});

describe("connectionTree — duplicateConnection error branch", () => {
  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistDuplicate).mockRejectedValueOnce("no room");

    useAppStore.getState().duplicateConnection("conn-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't duplicate “prod-gateway” — no room")
    );
  });
});

describe("connectionTree — moveConnectionToFile guards + error branch", () => {
  it("is a no-op for an unknown connection id", async () => {
    await useAppStore.getState().moveConnectionToFile("ghost", "other.json");
    expect(vi.mocked(apiMoveConnectionToFile)).not.toHaveBeenCalled();
  });

  it("is a no-op when the target source equals the current source", async () => {
    // Seeded connection has no `sourceFile` (=> null); moving to null is a no-op.
    seedConnectionsRegion({ connections: [makeConnection()] });
    await useAppStore.getState().moveConnectionToFile("conn-1", null);
    expect(vi.mocked(apiMoveConnectionToFile)).not.toHaveBeenCalled();
  });

  it("toasts (Error.message) when the move rejects", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(apiMoveConnectionToFile).mockRejectedValueOnce(new Error("denied"));

    await useAppStore.getState().moveConnectionToFile("conn-1", "team.json");

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move “prod-gateway” — denied")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(apiMoveConnectionToFile).mockRejectedValueOnce("denied-str");

    await useAppStore.getState().moveConnectionToFile("conn-1", "team.json");

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move “prod-gateway” — denied-str")
    );
  });
});

describe("connectionTree — saveConnectionToFile (#3590)", () => {
  it("persists the edit and move with one command and resolves to the saved entry", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    const edited = makeConnection({ name: "renamed", sourceFile: "team.json" });

    const saved = await useAppStore.getState().saveConnectionToFile(edited, null);

    expect(vi.mocked(apiSaveConnectionToFile)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiSaveConnectionToFile)).toHaveBeenCalledWith(edited, null);
    expect(vi.mocked(persistConnection)).not.toHaveBeenCalled();
    expect(vi.mocked(apiMoveConnectionToFile)).not.toHaveBeenCalled();
    expect(saved).toEqual(edited);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("toasts, reverts and resolves to null when the command rejects", async () => {
    const original = makeConnection();
    seedConnectionsRegion({ connections: [original] });
    vi.mocked(apiSaveConnectionToFile).mockRejectedValueOnce(new Error("denied"));

    const saved = await useAppStore
      .getState()
      .saveConnectionToFile(makeConnection({ name: "renamed", sourceFile: "team.json" }), null);

    expect(saved).toBeNull();
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save “renamed” — denied")
    );
    expect(currentConnectionsView().connections).toEqual([original]);
  });
});

describe("connectionTree — moveConnectionToFolder guard + error branch", () => {
  it("is a no-op for an unknown connection id", () => {
    useAppStore.getState().moveConnectionToFolder("ghost", "folder-1");
    expect(vi.mocked(persistConnection)).not.toHaveBeenCalled();
  });

  it("toasts (Error.message) when the move persist rejects", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("io"));

    useAppStore.getState().moveConnectionToFolder("conn-1", "folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move “prod-gateway” — io")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistConnection).mockRejectedValueOnce("io-str");

    useAppStore.getState().moveConnectionToFolder("conn-1", "folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move “prod-gateway” — io-str")
    );
  });
});

describe("connectionTree — bulkMoveConnectionsToFolder error branch", () => {
  it("toasts (Error.message) when a move persist rejects", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("io"));

    useAppStore.getState().bulkMoveConnectionsToFolder(["conn-1"], "folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move connections")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({ connections: [makeConnection()] });
    vi.mocked(persistConnection).mockRejectedValueOnce("io-str");

    useAppStore.getState().bulkMoveConnectionsToFolder(["conn-1"], "folder-1");
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't move connections")
    );
  });
});

describe("connectionTree — reorderConnections error branch", () => {
  it("toasts (Error.message) when persisting the new order rejects", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "a" }), makeConnection({ id: "b" })],
    });
    vi.mocked(persistConnectionOrder).mockRejectedValueOnce(new Error("io"));

    useAppStore.getState().reorderConnections(0, 1);
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save connection order — io")
    );
  });

  it("stringifies a non-Error rejection (String(err) branch)", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "a" }), makeConnection({ id: "b" })],
    });
    vi.mocked(persistConnectionOrder).mockRejectedValueOnce("io-str");

    useAppStore.getState().reorderConnections(0, 1);
    await flush();

    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't save connection order — io-str")
    );
  });
});

describe("connectionTree — retargetConnectionEditorFolder (#2979)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  function editorTabId(): string {
    useAppStore.getState().openConnectionEditorTab("new", "folder-a");
    const entry = Object.entries(useAppStore.getState().tabContent).find(
      ([, c]) => c.connectionEditorMeta
    );
    return entry![0];
  }

  it("re-points an open editor's target folder", () => {
    const tabId = editorTabId();
    useAppStore.getState().retargetConnectionEditorFolder(tabId, "folder-b");
    expect(useAppStore.getState().tabContent[tabId].connectionEditorMeta?.folderId).toBe(
      "folder-b"
    );
  });

  it("leaves state untouched for the same folder or a non-editor tab", () => {
    const tabId = editorTabId();
    const before = useAppStore.getState().tabContent;
    useAppStore.getState().retargetConnectionEditorFolder(tabId, "folder-a");
    useAppStore.getState().retargetConnectionEditorFolder("no-such-tab", "folder-b");
    expect(useAppStore.getState().tabContent).toBe(before);
  });
});
