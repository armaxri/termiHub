/**
 * `moveFolder` (#6839) against the faithful connections backend double: the
 * folder moves at once, the backend's recomputed path ids land, a cycle or a
 * name clash is refused with a toast naming the reason (nothing written), a
 * failed persist shows the folder back where disk has it, and Undo moves it
 * back to its old parent and place.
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
import { persistFolderMove } from "@/services/storage";
import {
  currentConnectionsView,
  ensureConnectionsSubscribed,
  setConnectionTransportForTest,
  stopConnectionsSubscription,
} from "./connectionsBridge";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";

const f = (id: string, name: string, parentId: string | null): ConnectionFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});

const FOLDERS = [
  f("Customers", "Customers", null),
  f("Prod", "Prod", null),
  f("Prod/Db", "Db", "Prod"),
  f("Staging", "Staging", null),
];
const CONNECTIONS: SavedConnection[] = [
  {
    id: "Prod/web",
    name: "web",
    folderId: "Prod",
    config: { type: "local", config: { shell: "bash" } },
  },
];

let transport: ConnectionsBackendDouble;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
}

const folderIds = () => currentConnectionsView().folders.map((x) => x.id);
const roots = () =>
  currentConnectionsView()
    .folders.filter((x) => x.parentId === null)
    .map((x) => x.id);

function undoToast(): { message: string; undo: () => void } {
  const [message, opts] = toastMock.info.mock.calls[toastMock.info.mock.calls.length - 1] as [
    string,
    { action: { label: string; onClick: () => void }; testId: string },
  ];
  expect(opts.action.label).toBe("Undo");
  expect(opts.testId).toBe("folder-move-undo-toast");
  return { message, undo: opts.action.onClick };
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

describe("appStore — moveFolder (#6839)", () => {
  it("nests a folder: it moves at once, then the backend's path ids land", async () => {
    useAppStore.getState().moveFolder("Prod", "Customers", null);
    // Optimistic: already under Customers, ids not yet recomputed.
    expect(currentConnectionsView().folders.find((x) => x.id === "Prod")?.parentId).toBe(
      "Customers"
    );
    await settle();

    expect(persistFolderMove).toHaveBeenCalledWith("Prod", "Customers", null);
    expect(folderIds().sort()).toEqual([
      "Customers",
      "Customers/Prod",
      "Customers/Prod/Db",
      "Staging",
    ]);
    expect(currentConnectionsView().connections[0].id).toBe("Customers/Prod/web");
    expect(undoToast().message).toBe("Moved “Prod” into “Customers”");
  });

  it("Undo moves the folder back to its old parent and place", async () => {
    useAppStore.getState().moveFolder("Prod", "Customers", null);
    await settle();
    undoToast().undo();
    await settle();

    expect(persistFolderMove).toHaveBeenLastCalledWith("Customers/Prod", null, 1);
    expect(roots()).toEqual(["Customers", "Prod", "Staging"]);
    expect(currentConnectionsView().connections[0].id).toBe("Prod/web");
    // The undo itself offers no further undo.
    expect(toastMock.info).toHaveBeenCalledTimes(1);
  });

  it("reorders among siblings and says so", async () => {
    useAppStore.getState().moveFolder("Staging", null, 0);
    expect(roots()).toEqual(["Staging", "Customers", "Prod"]);
    await settle();
    expect(
      transport
        .diskView()
        .folders.filter((x) => x.parentId === null)
        .map((x) => x.id)
    ).toEqual(["Staging", "Customers", "Prod"]);
    expect(undoToast().message).toBe("Moved “Staging”");
  });

  it("refuses a move into a subfolder with the reason, writing nothing", async () => {
    useAppStore.getState().moveFolder("Prod", "Prod/Db", null);
    await settle();
    expect(persistFolderMove).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith(
      "Couldn't move “Prod” — A folder cannot be moved into itself or one of its subfolders"
    );
    expect(folderIds()).toEqual(FOLDERS.map((x) => x.id));
    expect(toastMock.info).not.toHaveBeenCalled();
  });

  it("does nothing for a move to where the folder already is", async () => {
    useAppStore.getState().moveFolder("Prod", null, 1);
    await settle();
    expect(persistFolderMove).not.toHaveBeenCalled();
  });

  it("a failed persist shows the folder back where disk has it", async () => {
    transport.failNext("persistFolderMove", new Error("disk full"), { id: "Prod" });
    useAppStore.getState().moveFolder("Prod", "Customers", null);
    await settle();
    expect(currentConnectionsView().folders.find((x) => x.id === "Prod")?.parentId).toBeNull();
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    expect(toastMock.info).not.toHaveBeenCalled();
  });
});
