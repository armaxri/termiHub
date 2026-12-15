/**
 * The large-tree tools (#6842) against the faithful connections backend
 * double: Collapse / Expand all persist every folder that changes, and "Sort
 * by name" reorders one level through `move_folder` + `reorder_connections`,
 * shows at once, and its Undo restores the old order in one step.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

import { ConnectionsBackendDouble } from "@/test/connectionsBackendDouble";

const backend = vi.hoisted(() => ({ current: null as ConnectionsBackendDouble | null }));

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

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn((...a: [never]) => backend.current!.persistConnection(...a)),
  removeConnection: vi.fn((id: string) => backend.current!.removeConnection(id)),
  persistFolder: vi.fn((...a: [never]) => backend.current!.persistFolder(...a)),
  persistFolderMove: vi.fn((id: string, parentId: string | null, index: number | null) =>
    backend.current!.persistFolderMove(id, parentId, index)
  ),
  removeFolder: vi.fn(() => Promise.resolve()),
  persistAgent: vi.fn(() => Promise.resolve()),
  removeAgent: vi.fn(() => Promise.resolve()),
  reorderAgents: vi.fn(() => Promise.resolve()),
  reorderConnections: vi.fn((ids: string[]) => backend.current!.reorderConnections(ids)),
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
import { persistFolder, persistFolderMove, reorderConnections } from "@/services/storage";
import {
  currentConnectionsView,
  ensureConnectionsSubscribed,
  setConnectionTransportForTest,
  stopConnectionsSubscription,
} from "./connectionsBridge";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";

const f = (
  id: string,
  name: string,
  parentId: string | null,
  isExpanded = true
): ConnectionFolder => ({
  id,
  name,
  parentId,
  isExpanded,
});
const c = (id: string, name: string, folderId: string | null): SavedConnection => ({
  id,
  name,
  folderId,
  config: { type: "local", config: { shell: "bash" } },
});

const FOLDERS = [
  f("Site 10", "Site 10", null),
  f("dev", "dev", null, false),
  f("Site 2", "Site 2", null),
  f("Site 2/b", "b", "Site 2"),
  f("Site 2/a", "a", "Site 2", false),
];
const CONNECTIONS = [
  c("web10", "web10", null),
  c("Site 2/zeta", "zeta", "Site 2"),
  c("web2", "web2", null),
  c("Api", "Api", null),
  c("Site 2/alpha", "alpha", "Site 2"),
];

let transport: ConnectionsBackendDouble;

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(0);
}

const view = () => currentConnectionsView();
const rootFolders = () =>
  view()
    .folders.filter((x) => x.parentId === null)
    .map((x) => x.name);
const namesIn = (folderId: string | null) =>
  view()
    .connections.filter((x) => x.folderId === folderId)
    .map((x) => x.name);
const subfolders = (parentId: string) =>
  view()
    .folders.filter((x) => x.parentId === parentId)
    .map((x) => x.name);

function lastInfoToast(): { message: string; testId: string; undo?: () => void } {
  const [message, opts] = toastMock.info.mock.calls[toastMock.info.mock.calls.length - 1] as [
    string,
    { action?: { label: string; onClick: () => void }; testId: string },
  ];
  return { message, testId: opts.testId, undo: opts.action?.onClick };
}

beforeEach(async () => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  transport = new ConnectionsBackendDouble({ folders: FOLDERS, connections: CONNECTIONS });
  backend.current = transport;
  setConnectionTransportForTest(transport);
  await ensureConnectionsSubscribed();
  await settle();
});

afterEach(() => {
  stopConnectionsSubscription();
  setConnectionTransportForTest(null);
  backend.current = null;
  vi.useRealTimers();
});

describe("appStore — setFoldersExpanded (#6842)", () => {
  it("collapses every folder at once and persists only those that change", async () => {
    useAppStore.getState().setFoldersExpanded(
      FOLDERS.map((x) => x.id),
      false
    );
    expect(view().folders.every((x) => !x.isExpanded)).toBe(true);
    await settle();
    expect(persistFolder).toHaveBeenCalledTimes(3);
    expect(transport.diskView().folders.every((x) => !x.isExpanded)).toBe(true);
  });

  it("expands a subtree only", async () => {
    useAppStore.getState().setFoldersExpanded(["Site 2", "Site 2/a", "Site 2/b"], true);
    await settle();
    const expanded = transport
      .diskView()
      .folders.filter((x) => x.isExpanded)
      .map((x) => x.id);
    expect(expanded.sort()).toEqual(["Site 10", "Site 2", "Site 2/a", "Site 2/b"]);
  });

  it("writes nothing when nothing changes", async () => {
    useAppStore.getState().setFoldersExpanded(["Site 10"], true);
    await settle();
    expect(persistFolder).not.toHaveBeenCalled();
  });
});

describe("appStore — sortFolderByName (#6842)", () => {
  it("sorts the top level naturally, at once, and persists it", async () => {
    useAppStore.getState().sortFolderByName(null);
    expect(rootFolders()).toEqual(["dev", "Site 2", "Site 10"]);
    expect(namesIn(null)).toEqual(["Api", "web2", "web10"]);
    await settle();

    const disk = transport.diskView();
    expect(disk.folders.filter((x) => x.parentId === null).map((x) => x.id)).toEqual([
      "dev",
      "Site 2",
      "Site 10",
    ]);
    expect(disk.connections.filter((x) => x.folderId === null).map((x) => x.id)).toEqual([
      "Api",
      "web2",
      "web10",
    ]);
    // A deeper level keeps its order.
    expect(subfolders("Site 2")).toEqual(["b", "a"]);
    expect(namesIn("Site 2")).toEqual(["zeta", "alpha"]);
    expect(persistFolderMove).toHaveBeenCalled();
    for (const call of vi.mocked(persistFolderMove).mock.calls) expect(call[1]).toBeNull();
    expect(reorderConnections).toHaveBeenCalledTimes(1);
    expect(lastInfoToast()).toMatchObject({
      message: "Sorted the top level by name",
      testId: "sort-by-name-undo-toast",
    });
  });

  it("sorts one folder's own subfolders and connections", async () => {
    useAppStore.getState().sortFolderByName("Site 2");
    await settle();
    expect(subfolders("Site 2")).toEqual(["a", "b"]);
    expect(namesIn("Site 2")).toEqual(["alpha", "zeta"]);
    expect(rootFolders()).toEqual(["Site 10", "dev", "Site 2"]);
    expect(lastInfoToast().message).toBe("Sorted “Site 2” by name");
  });

  it("Undo restores the old order in one step", async () => {
    useAppStore.getState().sortFolderByName(null);
    await settle();
    const { undo } = lastInfoToast();
    undo?.();
    await settle();

    const disk = transport.diskView();
    expect(disk.folders.map((x) => x.id)).toEqual(FOLDERS.map((x) => x.id));
    expect(disk.connections.map((x) => x.id)).toEqual(CONNECTIONS.map((x) => x.id));
    // The undo offers no further undo.
    expect(toastMock.info).toHaveBeenCalledTimes(1);
  });

  it("says so when the level is already sorted, writing nothing", async () => {
    useAppStore.getState().sortFolderByName(null);
    await settle();
    vi.clearAllMocks();
    useAppStore.getState().sortFolderByName(null);
    await settle();
    expect(persistFolderMove).not.toHaveBeenCalled();
    expect(reorderConnections).not.toHaveBeenCalled();
    expect(lastInfoToast()).toMatchObject({
      message: "The top level is already sorted by name",
      testId: "sort-by-name-noop-toast",
    });
  });

  it("shows disk again and says why when the persist fails", async () => {
    transport.failNext("reorderConnections", new Error("disk full"));
    useAppStore.getState().sortFolderByName(null);
    await settle();
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't sort the top level by name — disk full");
    expect(namesIn(null)).toEqual(["web10", "web2", "Api"]);
  });
});
