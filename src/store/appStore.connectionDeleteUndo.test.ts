/**
 * `deleteConnectionsWithUndo` (#6837): the connection counterpart of the folder
 * delete with Undo (#5158). The rows disappear at once, but the backend delete —
 * which also removes the connection's stored credentials — and the referential
 * sweep wait out the 10 s undo window. Undo therefore restores id, order,
 * folder, credentials and references exactly, with nothing written; a delete
 * still pending when the app quits is committed then, so no secret is orphaned.
 *
 * Driven against the faithful connections backend double (#2831). The double's
 * `removeConnection` also drops the id's entries from an in-memory credential
 * map that stands in for the keychain / vault — the real one is never touched.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { ConnectionsBackendDouble } from "@/test/connectionsBackendDouble";

const backend = vi.hoisted(() => ({ current: null as ConnectionsBackendDouble | null }));
/** Stand-in for the credential store: connection id → saved secret. */
const secrets = vi.hoisted(() => new Map<string, string>());

const { mockStopPersistentSession, toastMock } = vi.hoisted(() => ({
  mockStopPersistentSession: vi.fn().mockResolvedValue(undefined),
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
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
  persistConnection: vi.fn((...a: [never]) => backend.current!.persistConnection(...a)),
  // Like the Rust `delete_connection`: the credentials go with the connection.
  removeConnection: vi.fn(async (id: string) => {
    await backend.current!.removeConnection(id);
    secrets.delete(id);
  }),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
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
import { removeConnection } from "@/services/storage";
import {
  currentConnectionsView,
  ensureConnectionsSubscribed,
  setConnectionTransportForTest,
  stopConnectionsSubscription,
} from "./connectionsBridge";
import { UNDO_WINDOW_MS, flushPendingDeletes } from "@/utils/undoableDelete";
import type { ConnectionFolder, PersistentSessionEntry, SavedConnection } from "@/types/connection";
import type { TabContent } from "@/types/terminal";

const work: ConnectionFolder = { id: "Work", name: "Work", parentId: null, isExpanded: true };

function makeConnection(id: string, folderId: string | null = null): SavedConnection {
  return {
    id,
    name: id,
    config: { type: "ssh", config: { host: `h-${id}`, port: 22 } } as never,
    folderId,
  };
}

const CONNECTIONS = [
  makeConnection("web01", "Work"),
  makeConnection("db01", "Work"),
  makeConnection("cache01"),
  makeConnection("lb01"),
];

let transport: ConnectionsBackendDouble;

function ids(): string[] {
  return currentConnectionsView().connections.map((c) => c.id);
}

/** Let the bridge's catch-up and the double's later-macrotask frames land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

function undoToast(): { message: string; undo: () => void } {
  const [message, opts] = toastMock.info.mock.calls[toastMock.info.mock.calls.length - 1] as [
    string,
    { action: { label: string; onClick: () => void }; duration: number; testId: string },
  ];
  expect(opts.action.label).toBe("Undo");
  expect(opts.duration).toBe(UNDO_WINDOW_MS);
  expect(opts.testId).toBe("connection-delete-undo-toast");
  return { message, undo: opts.action.onClick };
}

function seedDependents(connectionId: string): void {
  useAppStore.setState({
    persistentSessions: {
      [connectionId]: {
        connectionId,
        sessionId: "live-session",
        state: "running",
        attachedTabIds: [],
      } satisfies PersistentSessionEntry,
    },
    tabContent: {
      "tab-1": {
        id: "tab-1",
        sessionId: "sess-1",
        title: "Tab 1",
        connectionType: "ssh",
        contentType: "terminal",
        config: { type: "ssh", config: { host: "h", port: 22 } } as never,
        connectionId,
      } as TabContent,
    },
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  secrets.clear();
  for (const c of CONNECTIONS) secrets.set(c.id, `secret-${c.id}`);
  transport = new ConnectionsBackendDouble({ folders: [work], connections: CONNECTIONS });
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

describe("appStore — deleteConnectionsWithUndo (#6837)", () => {
  it("hides a single connection at once and writes nothing inside the window", async () => {
    useAppStore.getState().deleteConnectionsWithUndo(["db01"]);

    expect(ids()).toEqual(["web01", "cache01", "lb01"]);
    expect(undoToast().message).toBe("Deleted “db01”");
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1);
    expect(removeConnection).not.toHaveBeenCalled();
    expect(transport.diskView().connections).toHaveLength(4);
    expect(secrets.get("db01")).toBe("secret-db01");
  });

  it("names the count for a bulk delete", () => {
    useAppStore.getState().deleteConnectionsWithUndo(["web01", "cache01", "lb01"]);
    expect(ids()).toEqual(["db01"]);
    expect(undoToast().message).toBe("Deleted 3 connections");
  });

  it("Undo restores ids, order, folder and credentials exactly, writing nothing", async () => {
    seedDependents("db01");
    useAppStore.getState().deleteConnectionsWithUndo(["web01", "db01", "lb01"]);
    expect(ids()).toEqual(["cache01"]);

    undoToast().undo();
    await settle();

    expect(currentConnectionsView().connections).toEqual(CONNECTIONS);
    expect(currentConnectionsView().folders).toEqual([work]);
    vi.advanceTimersByTime(UNDO_WINDOW_MS * 2);
    await settle();
    expect(removeConnection).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
    // Credentials and references were never touched.
    expect([...secrets.keys()]).toEqual(["web01", "db01", "cache01", "lb01"]);
    expect(mockStopPersistentSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().persistentSessions["db01"]).toBeDefined();
    expect(useAppStore.getState().tabContent["tab-1"].connectionId).toBe("db01");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("commits after the window: deletes, removes credentials and sweeps refs", async () => {
    seedDependents("db01");
    useAppStore.getState().deleteConnectionsWithUndo(["db01", "lb01"]);
    // The sweep waits for the commit too.
    expect(mockStopPersistentSession).not.toHaveBeenCalled();

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await settle();

    expect(removeConnection).toHaveBeenCalledWith("db01", undefined);
    expect(removeConnection).toHaveBeenCalledWith("lb01", undefined);
    expect(transport.diskView().connections.map((c) => c.id)).toEqual(["web01", "cache01"]);
    expect(secrets.has("db01")).toBe(false);
    expect(secrets.has("lb01")).toBe(false);
    expect(secrets.get("web01")).toBe("secret-web01");
    expect(ids()).toEqual(["web01", "cache01"]);
    expect(mockStopPersistentSession).toHaveBeenCalledWith("db01");
    expect(useAppStore.getState().persistentSessions["db01"]).toBeUndefined();
    expect(useAppStore.getState().tabContent["tab-1"].connectionId).toBeUndefined();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("a quit inside the window commits the delete, credentials included", async () => {
    useAppStore.getState().deleteConnectionsWithUndo(["cache01"]);
    expect(secrets.has("cache01")).toBe(true);

    // What the quit and window-close paths await before letting go.
    await flushPendingDeletes();

    expect(removeConnection).toHaveBeenCalledWith("cache01", undefined);
    expect(secrets.has("cache01")).toBe(false);
    expect(transport.diskView().connections.map((c) => c.id)).not.toContain("cache01");
    // An Undo after the flush cannot bring it back, and says so.
    undoToast().undo();
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("already deleted"));
  });

  it("a failed commit shows that row again and keeps its siblings deleted", async () => {
    transport.failNext("removeConnection", new Error("disk full"), { id: "db01" });
    seedDependents("db01");
    useAppStore.getState().deleteConnectionsWithUndo(["db01", "lb01"]);

    vi.advanceTimersByTime(UNDO_WINDOW_MS);
    await settle();

    expect(ids()).toEqual(["web01", "db01", "cache01"]);
    expect(currentConnectionsView().connections.find((c) => c.id === "db01")?.folderId).toBe(
      "Work"
    );
    // One "Couldn't …" failure toast, the reason in its description (#6972).
    expect(toastMock.failure).toHaveBeenCalledWith({
      title: "Couldn't delete “db01”",
      reason: expect.objectContaining({ message: "disk full" }),
    });
    // The connection that stays keeps its secret and its session.
    expect(secrets.get("db01")).toBe("secret-db01");
    expect(mockStopPersistentSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().persistentSessions["db01"]).toBeDefined();
  });

  it("is a no-op for unknown ids", () => {
    useAppStore.getState().deleteConnectionsWithUndo(["nope"]);
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(ids()).toHaveLength(4);
  });
});
