/**
 * "Edit N connections…" end to end (#7325): the dialog, the store
 * side and the persist path in one chain.
 *
 * The other two suites each mock the other half: `ConnectionList.bulk-edit`
 * mocks `applyBulkConnectionEdit`, and `connectionBulkEdit` mocks
 * `updateConnection`, the connections bridge and the trust service. Here only
 * the outermost seams are doubles (the trust service's own backend calls fail
 * quietly, as its contract allows): the persist commands run against the
 * faithful connections backend double (#2831: "disk", the fold into the region
 * and its later-macrotask frame), and the toast is captured so its Undo can be
 * pressed. Everything between a click on Save and the bytes on "disk" is the
 * real code, so a snapshot landing between two saves, a partial failure and the
 * Undo are graded on what is stored.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { ConnectionsBackendDouble } from "@/test/connectionsBackendDouble";

const backend = vi.hoisted(() => ({ current: null as ConnectionsBackendDouble | null }));
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(() => "toast-id"),
  promise: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@/services/storage", async () => {
  const actual = await vi.importActual<typeof import("@/services/storage")>("@/services/storage");
  return {
    ...actual,
    persistConnection: vi.fn((...a: [never]) => backend.current!.persistConnection(...a)),
  };
});
vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: toastMock };
});

import { useAppStore } from "@/store/appStore";
import {
  ensureConnectionsSubscribed,
  setConnectionTransportForTest,
  stopConnectionsSubscription,
} from "@/store/connectionsBridge";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { AppSettings, SavedConnection } from "@/types/connection";
import { ConnectionList } from "./ConnectionList";
import { useBulkEditRequest } from "./bulkEditRequest";

const baseSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

function ssh(id: string, username: string, iconColor?: string): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: `h-${id}`, port: 22, username } },
    ...(iconColor ? { iconColor } : {}),
  };
}
const shell: SavedConnection = {
  id: "shell",
  name: "shell",
  folderId: null,
  config: { type: "local", config: { shell: "bash" } },
};

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const row = (id: string) => q(`connection-item-${id}`);

/** What "disk" holds for `id`: its username (SSH only) and icon color. */
function stored(id: string): { username?: string; iconColor?: string } {
  const c = backend.current!.diskView().connections.find((x) => x.id === id)!;
  const config = c.config.config as { username?: string };
  return { username: config.username, iconColor: c.iconColor };
}

/** Let the bridge's catch-up and the double's later-macrotask frames land. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

function click(id: string, mods: MouseEventInit = {}) {
  act(() => {
    row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...mods }));
  });
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The last toast with an Undo action: its message and the Undo press. */
function undoToast(): { message: string; undo: () => void } {
  const call = [...toastMock.info.mock.calls]
    .reverse()
    .find(([, opts]) => (opts as { action?: unknown } | undefined)?.action);
  expect(call, "no Undo toast was shown").toBeTruthy();
  const [message, opts] = call as [
    string,
    { action: { label: string; onClick: () => void }; testId: string },
  ];
  expect(opts.action.label).toBe("Undo");
  expect(opts.testId).toBe("bulk-edit-undo-toast");
  return { message, undo: opts.action.onClick };
}

setupSettingsRegion();

describe("Edit N connections… against the store and the persist path (#7325)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useBulkEditRequest.setState({ selection: [], editIds: null });
    seedSettings({ ...baseSettings });
  });

  afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    await settle();
    stopConnectionsSubscription();
    setConnectionTransportForTest(null);
    backend.current = null;
    vi.useRealTimers();
  });

  async function render(connections: SavedConnection[]) {
    backend.current = new ConnectionsBackendDouble({ folders: [], connections });
    setConnectionTransportForTest(backend.current);
    await ensureConnectionsSubscribed();
    await settle();
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      )
    );
    await settle();
  }

  async function openBulkEdit(ids: string[]) {
    click(ids[0]);
    for (const id of ids.slice(1)) click(id, { ctrlKey: true });
    act(() => {
      row(ids[0]).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => q("context-connection-bulk-edit").click());
    await settle();
    expect(q("bulk-edit-dialog").textContent).toContain(`Edit ${ids.length} connections`);
  }

  async function save() {
    await act(async () => q("bulk-edit-save").click());
    await settle();
  }

  it("writes the changed field of every connection to disk, and Undo writes it back", async () => {
    await render([ssh("web", "root", "red"), ssh("db", "deploy"), ssh("cache", "admin"), shell]);
    await openBulkEdit(["web", "db", "cache"]);
    typeInto(q("bulk-edit-username") as HTMLInputElement, "ops");
    await save();

    expect(q("bulk-edit-dialog")).toBeNull();
    // One save per connection, in turn, through the persist command.
    expect(backend.current!.calls).toEqual([
      "persistConnection",
      "persistConnection",
      "persistConnection",
    ]);
    expect(stored("web")).toEqual({ username: "ops", iconColor: "red" });
    expect(stored("db")).toEqual({ username: "ops", iconColor: undefined });
    expect(stored("cache")).toEqual({ username: "ops", iconColor: undefined });
    // The connection outside the selection is untouched, on disk and in the tree.
    expect(backend.current!.diskView().connections.find((c) => c.id === "shell")).toEqual(shell);
    expect(backend.current!.regionView()).toEqual(backend.current!.diskView());
    // The connections domain dispatches no intents: the persist command is the writer.
    expect(backend.current!.dispatched).toEqual([]);

    const toast = undoToast();
    expect(toast.message).toBe("Changed 3 connections");
    await act(async () => toast.undo());
    await settle();

    expect(backend.current!.calls).toHaveLength(6);
    expect(stored("web")).toEqual({ username: "root", iconColor: "red" });
    expect(stored("db")).toEqual({ username: "deploy", iconColor: undefined });
    expect(stored("cache")).toEqual({ username: "admin", iconColor: undefined });
    expect(backend.current!.regionView()).toEqual(backend.current!.diskView());
  });

  it("keeps the other connections' saves when one fails, and Undo reverts only those", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy"), ssh("cache", "admin")]);
    await openBulkEdit(["web", "db", "cache"]);
    typeInto(q("bulk-edit-username") as HTMLInputElement, "ops");
    backend.current!.failNext("persistConnection", new Error("disk full"), { id: "db" });
    await save();

    // The failed one keeps what disk has; the tree shows disk, not the attempt.
    expect(stored("web").username).toBe("ops");
    expect(stored("db").username).toBe("deploy");
    expect(stored("cache").username).toBe("ops");
    expect(backend.current!.regionView()).toEqual(backend.current!.diskView());
    expect(toastMock.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't save “db”" })
    );

    const toast = undoToast();
    expect(toast.message).toBe("Changed 2 connections");
    await act(async () => toast.undo());
    await settle();

    expect(stored("web").username).toBe("root");
    expect(stored("db").username).toBe("deploy");
    expect(stored("cache").username).toBe("admin");
    // Two reverts were written; the connection that never changed was not.
    expect(backend.current!.calls).toHaveLength(5);
  });

  it("Undo keeps an edit made to another field after the bulk edit", async () => {
    await render([ssh("web", "root"), ssh("db", "deploy")]);
    await openBulkEdit(["web", "db"]);
    typeInto(q("bulk-edit-username") as HTMLInputElement, "ops");
    await save();
    const toast = undoToast();

    // A later, separate save of another field of one of them.
    const web = backend.current!.diskView().connections.find((c) => c.id === "web")!;
    await act(async () => {
      await useAppStore.getState().updateConnection({ ...web, iconColor: "green" });
    });
    await settle();
    expect(stored("web")).toEqual({ username: "ops", iconColor: "green" });

    await act(async () => toast.undo());
    await settle();
    expect(stored("web")).toEqual({ username: "root", iconColor: "green" });
    expect(stored("db")).toEqual({ username: "deploy", iconColor: undefined });
  });

  it("changes the icon color of every type and leaves the SSH fields of the others alone", async () => {
    await render([ssh("web", "root"), shell]);
    await openBulkEdit(["web", "shell"]);
    act(() => q("icon-color-swatch-green").click());
    await save();

    expect(stored("web")).toEqual({ username: "root", iconColor: "green" });
    const savedShell = backend.current!.diskView().connections.find((c) => c.id === "shell")!;
    expect(savedShell).toEqual({ ...shell, iconColor: "green" });
    expect(undoToast().message).toBe("Changed 2 connections");
  });
});
