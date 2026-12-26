/**
 * The import result (#6812): after a PuTTY / MobaXterm / ssh-config import the
 * toast names the destination folder and offers Show and Undo. Undo removes
 * exactly the connections and the new folders of that import — their stored
 * credentials included — behind the same deferred delete as
 * `deleteConnectionsWithUndo` (#6837), so its own Undo writes nothing.
 *
 * Driven against the faithful connections backend double (#2831), with an
 * in-memory credential map standing in for the keychain / vault.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

import { ConnectionsBackendDouble } from "@/test/connectionsBackendDouble";

const backend = vi.hoisted(() => ({ current: null as ConnectionsBackendDouble | null }));
/** Stand-in for the credential store: connection id → saved secret. */
const secrets = vi.hoisted(() => new Map<string, string>());

const { mockStopPersistentSession, toastMock } = vi.hoisted(() => ({
  mockStopPersistentSession: vi.fn().mockResolvedValue(undefined),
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

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  // A saved secret goes to the credential store with the connection.
  persistConnection: vi.fn(async (c: SavedConnection) => {
    const id = await backend.current!.persistConnection(c);
    secrets.set(id, `secret-${id}`);
    return id;
  }),
  // Like the Rust `delete_connection`: the credentials go with the connection.
  removeConnection: vi.fn(async (id: string) => {
    await backend.current!.removeConnection(id);
    secrets.delete(id);
  }),
  persistFolder: vi.fn((f: ConnectionFolder) => backend.current!.persistFolder(f)),
  removeFolder: vi.fn((id: string) => backend.current!.removeFolder(id)),
  persistAgent: vi.fn(() => Promise.resolve()),
  removeAgent: vi.fn(() => Promise.resolve()),
  reorderAgents: vi.fn(() => Promise.resolve()),
  reorderConnections: vi.fn(() => Promise.resolve()),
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

vi.mock("@/services/api", () => ({
  startPersistentSession: vi.fn().mockResolvedValue("mock-session-id"),
  stopPersistentSession: mockStopPersistentSession,
  attachPersistentTab: vi.fn().mockResolvedValue(1),
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  getConnectionTypes: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: toastMock };
});

import { useAppStore } from "./appStore";
import { loadConnections, removeConnection, removeFolder } from "@/services/storage";
import {
  currentConnectionsView,
  ensureConnectionsSubscribed,
  setConnectionTransportForTest,
  stopConnectionsSubscription,
} from "./connectionsBridge";
import { UNDO_WINDOW_MS, flushPendingDeletes } from "@/utils/undoableDelete";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";

const work: ConnectionFolder = { id: "Work", name: "Work", parentId: null, isExpanded: true };
const lab: ConnectionFolder = { id: "Work/Lab", name: "Lab", parentId: "Work", isExpanded: true };

function makeConnection(id: string, folderId: string | null = null): SavedConnection {
  return {
    id,
    name: id,
    config: { type: "ssh", config: { host: `h-${id}`, port: 22 } } as never,
    folderId,
  };
}

const EXISTING = [makeConnection("web01", "Work"), makeConnection("cache01")];

let transport: ConnectionsBackendDouble;

function ids(): string[] {
  return currentConnectionsView().connections.map((c) => c.id);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(0);
}

interface ResultToast {
  message: string;
  show: () => void;
  undo: () => void;
}

interface ResultToastOpts {
  testId: string;
  details?: string[];
  duration?: number;
  action: { label: string; testId?: string; onClick: () => void };
  cancel?: { label: string; onClick: () => void };
  link: { label: string; testId?: string; onClick: () => void };
}

/** The last import result toast's options: an info toast, like every undo offer (#9110). */
function resultToastCall(): [string, ResultToastOpts] {
  const calls = toastMock.info.mock.calls as unknown as [string, ResultToastOpts][];
  const call = calls.filter(([, o]) => o?.testId === "connection-import-result-toast").pop();
  expect(call).toBeDefined();
  return call!;
}

function resultToast(): ResultToast {
  const [message, opts] = resultToastCall();
  // One undo look (#9110): Undo is the only button, Show is the link.
  expect(opts.cancel).toBeUndefined();
  expect(opts.link.label).toBe("Show");
  expect(opts.action.label).toBe("Undo");
  return { message, show: opts.link.onClick, undo: opts.action.onClick };
}

function removedToast(): { message: string; undo: () => void } {
  const [message, opts] = toastMock.info.mock.calls[
    toastMock.info.mock.calls.length - 1
  ] as unknown as [string, { action: { onClick: () => void }; testId: string }];
  expect(opts.testId).toBe("connection-import-undo-toast");
  return { message, undo: opts.action.onClick };
}

beforeEach(async () => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  secrets.clear();
  for (const c of EXISTING) secrets.set(c.id, `secret-${c.id}`);
  transport = new ConnectionsBackendDouble({ folders: [work], connections: EXISTING });
  // Like the backend: the stored id is derived from folder + name.
  transport.recomputeIdsOnSave((c) => `${c.folderId ?? ""}/${c.name}`);
  backend.current = transport;
  setConnectionTransportForTest(transport);
  await ensureConnectionsSubscribed();
  await settle();
});

afterEach(async () => {
  await flushPendingDeletes();
  await settle();
  stopConnectionsSubscription();
  setConnectionTransportForTest(null);
  backend.current = null;
  vi.useRealTimers();
});

/** A MobaXterm-like import: a new Lab folder under Work, two sessions in it. */
async function importIntoNewLab(): Promise<void> {
  await useAppStore
    .getState()
    .importConnectionTree(
      [lab],
      [makeConnection("conn-1", lab.id), makeConnection("conn-2", lab.id)]
    );
  await settle();
}

describe("appStore — import result with Show and Undo (#6812)", () => {
  it("names the destination folder and offers Show and Undo", async () => {
    await importIntoNewLab();
    expect(resultToast().message).toBe("Imported 2 connections into Work / Lab");
  });

  it("is an undo offer like every other: info glyph, one Undo, Show as the link (#9110)", async () => {
    await importIntoNewLab();
    // Not the green success toast (#5956): the info toast showUndoToast raises.
    expect(toastMock.success).not.toHaveBeenCalled();
    const [, opts] = resultToastCall();
    expect(opts.duration).toBe(UNDO_WINDOW_MS);
    expect(opts.action.testId).toBe("connection-import-result-undo");
    expect(opts.link.testId).toBe("connection-import-result-show");
    // Navigation never sits in the decline slot.
    expect(opts.cancel).toBeUndefined();
  });

  it("names the top level for a root import", async () => {
    useAppStore.getState().bulkAddConnections([makeConnection("conn-1")]);
    await settle();
    expect(resultToast().message).toBe("Imported 1 connection into Connections");
  });

  it("Undo removes exactly this import, credentials and new folder included", async () => {
    await importIntoNewLab();
    expect(ids()).toEqual(["web01", "cache01", "Work/Lab/conn-1", "Work/Lab/conn-2"]);
    expect(secrets.has("Work/Lab/conn-1")).toBe(true);

    resultToast().undo();
    // Hidden at once, nothing written inside the window.
    expect(ids()).toEqual(["web01", "cache01"]);
    expect(currentConnectionsView().folders.map((f) => f.id)).toEqual(["Work"]);
    expect(removedToast().message).toBe("Removed the 2 imported connections");
    expect(removeConnection).not.toHaveBeenCalled();

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await settle();

    expect(
      vi
        .mocked(removeConnection)
        .mock.calls.map((c) => c[0])
        .sort()
    ).toEqual(["Work/Lab/conn-1", "Work/Lab/conn-2"]);
    expect(removeFolder).toHaveBeenCalledTimes(1);
    expect(removeFolder).toHaveBeenCalledWith("Work/Lab");
    expect(transport.diskView()).toEqual({ folders: [work], connections: EXISTING });
    expect([...secrets.keys()]).toEqual(["web01", "cache01"]);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("keeps an existing destination folder and its other connections", async () => {
    useAppStore.getState().bulkAddConnections([makeConnection("conn-1", "Work")]);
    await settle();
    expect(resultToast().message).toBe("Imported 1 connection into Work");

    resultToast().undo();
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await settle();

    expect(removeFolder).not.toHaveBeenCalled();
    expect(transport.diskView()).toEqual({ folders: [work], connections: EXISTING });
  });

  it("Undo of the removal restores the import, writing nothing", async () => {
    await importIntoNewLab();
    resultToast().undo();
    removedToast().undo();
    await settle();

    expect(ids()).toEqual(["web01", "cache01", "Work/Lab/conn-1", "Work/Lab/conn-2"]);
    expect(currentConnectionsView().folders.map((f) => f.id)).toEqual(["Work", "Work/Lab"]);
    vi.advanceTimersByTime(UNDO_WINDOW_MS * 2);
    await settle();
    expect(removeConnection).not.toHaveBeenCalled();
    expect(removeFolder).not.toHaveBeenCalled();
    expect(secrets.has("Work/Lab/conn-2")).toBe(true);
  });

  it("a quit inside the window commits the removal, credentials included", async () => {
    await importIntoNewLab();
    resultToast().undo();
    await flushPendingDeletes();
    await settle();
    expect(transport.diskView()).toEqual({ folders: [work], connections: EXISTING });
    expect(secrets.has("Work/Lab/conn-1")).toBe(false);
  });

  it("offers Undo only for the connections that were saved", async () => {
    transport.failNext("persistConnection", new Error("disk full"), { id: "conn-2" });
    useAppStore.getState().bulkAddConnections([makeConnection("conn-1"), makeConnection("conn-2")]);
    await settle();
    // One result for the whole import (#7197), not a failure beside a success.
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith(
      "Imported 1 of 2 connections into Connections — 1 couldn't be saved: conn-2 (disk full)"
    );
    const failure = toastMock.failure.mock.calls[0][0];
    // Retry leads a partial import (#9021); Undo stays, as the quieter button.
    expect(failure.action?.label).toBe("Retry 1");
    expect(failure.cancel?.label).toBe("Undo");
    expect(failure.link?.label).toBe("Show");
    failure.cancel?.onClick();
    expect(removedToast().message).toBe("Removed the 1 imported connection");
  });

  it("Retry imports only the connections that failed, into the same folder (#9021)", async () => {
    transport.failNext("persistConnection", new Error("disk full"), { id: "conn-2" });
    useAppStore
      .getState()
      .bulkAddConnections([
        makeConnection("conn-1"),
        makeConnection("conn-2"),
        makeConnection("conn-3"),
      ]);
    await settle();
    const failure = toastMock.failure.mock.calls[0][0];
    expect(failure.action?.testId).toBe("connection-import-result-retry");
    expect(failure.action?.label).toBe("Retry 1");

    const persist = vi.spyOn(transport, "persistConnection");
    failure.action?.onClick();
    // A second press does not import it twice.
    failure.action?.onClick();
    await settle();

    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0][0]).toEqual(expect.objectContaining({ name: "conn-2" }));
    expect(resultToast().message).toBe("Imported 1 connection into Connections");
    const names = transport.diskView().connections.map((c) => c.name);
    expect(names.filter((n) => n.startsWith("conn-")).sort()).toEqual([
      "conn-1",
      "conn-2",
      "conn-3",
    ]);
  });

  it("Show switches to the Connections view and expands the destination", async () => {
    await importIntoNewLab();
    useAppStore.setState({ sidebarView: "workspaces" as never, sidebarCollapsed: true });
    await useAppStore.getState().toggleFolder("Work");
    await settle();
    expect(currentConnectionsView().folders.find((f) => f.id === "Work")?.isExpanded).toBe(false);

    resultToast().show();
    await settle();

    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    expect(currentConnectionsView().folders.find((f) => f.id === "Work")?.isExpanded).toBe(true);
  });
});

describe("appStore — result of an import the backend saved (#8700)", () => {
  /** Like the JSON import: the backend writes a new Lab folder and one connection. */
  async function backendImport(): Promise<void> {
    await transport.persistFolder(lab);
    await transport.persistConnection(makeConnection("conn-1", lab.id));
    vi.mocked(loadConnections).mockResolvedValueOnce({
      ...transport.diskView(),
      agents: [],
      externalErrors: [],
    } as never);
    await settle();
  }

  it("names where the connections landed and offers Show and Undo", async () => {
    await backendImport();
    await useAppStore.getState().announceSavedImport({
      connectionIds: ["Work/Lab/conn-1"],
      createdFolderIds: ["Work/Lab"],
      message: (destination) => `Imported 1 connection into ${destination}, skipped 2`,
      notes: ["A note"],
    });

    const toast = resultToast();
    expect(toast.message).toBe("Imported 1 connection into Work / Lab, skipped 2");
    expect(resultToastCall()[1].details).toEqual(["A note"]);

    toast.undo();
    expect(ids()).toEqual(["web01", "cache01"]);
    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await settle();
    expect(removeConnection).toHaveBeenCalledWith("Work/Lab/conn-1", undefined);
    expect(removeFolder).toHaveBeenCalledWith("Work/Lab");
    expect(transport.diskView()).toEqual({ folders: [work], connections: EXISTING });
  });

  it("uses the standard line without a message", async () => {
    await backendImport();
    await useAppStore.getState().announceSavedImport({
      connectionIds: ["Work/Lab/conn-1"],
      createdFolderIds: ["Work/Lab"],
    });
    expect(resultToast().message).toBe("Imported 1 connection into Work / Lab");
  });
});
