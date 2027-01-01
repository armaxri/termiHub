import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

/**
 * Regression suite for #1472 — no user-initiated mutating action dispatched
 * from appStore should resolve silently. Each test rejects the underlying
 * persist/command and asserts a recoverable `toast.error` fires (rather than
 * the failure being swallowed by a bare `console.error`).
 */

// Mock the toast hub so we can assert feedback without real DOM toasts.
const toastSuccess = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const toastError = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const toastLoading = vi.fn((_message: unknown, _opts?: unknown) => "toast-id");
vi.mock("@/components/ui", () => ({
  toast: {
    success: (message: unknown, opts?: unknown) =>
      opts === undefined ? toastSuccess(message) : toastSuccess(message, opts),
    failure: (f: ToastFailure) => failureTo(toastError, f),
    error: (message: unknown, opts?: unknown) =>
      opts === undefined ? toastError(message) : toastError(message, opts),
    loading: (message: unknown, opts?: unknown) =>
      opts === undefined ? toastLoading(message) : toastLoading(message, opts),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve("persisted-id")),
  persistDuplicate: vi.fn((c: { id: string }) => Promise.resolve({ id: c.id, secrets: "none" })),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  persistAgent: vi.fn(() => Promise.resolve()),
  removeAgent: vi.fn(() => Promise.resolve()),
  reorderAgents: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  disconnectAgent: vi.fn(() => Promise.resolve()),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(() => Promise.resolve({})),
  updateAgentDefinition: vi.fn(() => Promise.resolve({})),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(() => Promise.resolve({})),
  updateAgentFolder: vi.fn(() => Promise.resolve({})),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  getConnectionTypes: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([])),
  loadWorkspace: vi.fn(() => Promise.resolve({})),
  saveWorkspace: vi.fn(() => Promise.resolve()),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/lastSessionApi", () => ({
  saveLastSession: vi.fn(() => Promise.resolve()),
  loadLastSession: vi.fn(() => Promise.resolve(null)),
  clearLastSession: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "./appStore";
import { useFileBookmarksStore } from "./fileBookmarksStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import {
  persistConnection,
  persistDuplicate,
  removeConnection,
  persistFolder,
  removeFolder,
  persistAgent,
  removeAgent,
  reorderAgents,
  moveConnectionToFile,
} from "@/services/storage";
import {
  disconnectAgent,
  listAgentConnections,
  listAgentSessions,
  saveAgentDefinition,
  updateAgentDefinition,
  deleteAgentDefinition,
  deleteAgentFolder,
} from "@/services/api";
import { duplicateWorkspace } from "@/services/workspaceApi";
import { saveLastSession, clearLastSession } from "@/services/lastSessionApi";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";

function makeConnection(overrides: Partial<SavedConnection> = {}): SavedConnection {
  return {
    id: `conn-${Math.random().toString(36).slice(2, 8)}`,
    name: "prod-gateway",
    config: { type: "local", config: { shell: "bash" } },
    folderId: null,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<ConnectionFolder> = {}): ConnectionFolder {
  return {
    id: `folder-${Math.random().toString(36).slice(2, 8)}`,
    name: "Test Folder",
    parentId: null,
    isExpanded: false,
    ...overrides,
  };
}

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: `agent-${Math.random().toString(36).slice(2, 8)}`,
    name: "Test Agent",
    config: { host: "test.local", port: 22, username: "user", authMethod: "password" },
    isExpanded: false,
    connectionState: "disconnected",
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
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

const AGENT_ID = "agent-test-1";

setupConnectionsRegion();
setupAgentsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#1472 — connection mutating actions surface errors", () => {
  it("bulkDeleteConnections toasts on a rejected removal", async () => {
    vi.mocked(removeConnection).mockRejectedValueOnce(new Error("locked"));
    const conn = makeConnection();
    seedConnectionsRegion({ connections: [conn] });
    useAppStore.getState().bulkDeleteConnections([conn.id]);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("locked"));
  });

  it("addFolder toasts on a rejected persist", async () => {
    vi.mocked(persistFolder).mockRejectedValueOnce(new Error("disk full"));
    useAppStore.getState().addFolder(makeFolder({ name: "Servers" }));
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("Servers"));
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  it("deleteFolder toasts on a rejected removal", async () => {
    vi.mocked(removeFolder).mockRejectedValueOnce(new Error("nope"));
    const folder = makeFolder();
    seedConnectionsRegion({ folders: [folder] });
    useAppStore.getState().deleteFolder(folder.id);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("nope"));
  });

  it("toggleFolder toasts on a rejected persist", async () => {
    vi.mocked(persistFolder).mockRejectedValueOnce(new Error("io"));
    const folder = makeFolder();
    seedConnectionsRegion({ folders: [folder] });
    useAppStore.getState().toggleFolder(folder.id);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("io"));
  });

  it("duplicateConnection toasts on a rejected persist", async () => {
    vi.mocked(persistDuplicate).mockRejectedValueOnce(new Error("boom"));
    const conn = makeConnection({ name: "orig" });
    seedConnectionsRegion({ connections: [conn] });
    useAppStore.getState().duplicateConnection(conn.id);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("orig"));
  });

  it("moveConnectionToFile toasts on a rejected move", async () => {
    vi.mocked(moveConnectionToFile).mockRejectedValueOnce(new Error("perm"));
    const conn = makeConnection({ name: "mover", sourceFile: null });
    seedConnectionsRegion({ connections: [conn] });
    await useAppStore.getState().moveConnectionToFile(conn.id, "other.json");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("perm"));
  });

  it("moveConnectionToFolder toasts on a rejected persist", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("bad"));
    const conn = makeConnection({ name: "movee" });
    seedConnectionsRegion({ connections: [conn] });
    useAppStore.getState().moveConnectionToFolder(conn.id, "folder-1");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("bad"));
  });

  it("bulkMoveConnectionsToFolder toasts on a rejected persist", async () => {
    vi.mocked(persistConnection).mockRejectedValueOnce(new Error("nope"));
    const conn = makeConnection();
    seedConnectionsRegion({ connections: [conn] });
    useAppStore.getState().bulkMoveConnectionsToFolder([conn.id], "folder-1");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("nope"));
  });
});

describe("#1472 — agent mutating actions surface errors", () => {
  it("addRemoteAgent toasts on a rejected persist", async () => {
    vi.mocked(persistAgent).mockRejectedValueOnce(new Error("disk"));
    useAppStore.getState().addRemoteAgent(makeAgent({ name: "edge" }));
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("edge"));
  });

  it("updateRemoteAgent toasts on a rejected persist", async () => {
    vi.mocked(persistAgent).mockRejectedValueOnce(new Error("disk"));
    const agent = makeAgent({ name: "edge" });
    seedAgentsRegion({ remoteAgents: [agent] });
    useAppStore.getState().updateRemoteAgent({ ...agent, name: "edge2" });
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("edge2"));
  });

  it("updateRemoteAgent persists the agent's starred connections (#7230)", async () => {
    const agent = makeAgent({ name: "edge" });
    seedAgentsRegion({ remoteAgents: [agent] });
    vi.mocked(persistAgent).mockClear();
    useAppStore.getState().updateRemoteAgent({ ...agent, favoriteConnections: ["d1"] });
    useAppStore.getState().updateRemoteAgent({ ...agent, favoriteConnections: [] });
    await flush();
    expect(vi.mocked(persistAgent).mock.calls).toEqual([
      [expect.objectContaining({ id: agent.id, favoriteConnections: ["d1"] })],
      [expect.objectContaining({ id: agent.id, favoriteConnections: [] })],
    ]);
  });

  it("updateRemoteAgent without starred connections keeps the saved ones (#7230)", async () => {
    const agent = makeAgent({ name: "edge" });
    seedAgentsRegion({ remoteAgents: [{ ...agent, favoriteConnections: ["d1"] }] });
    vi.mocked(persistAgent).mockClear();
    useAppStore.getState().updateRemoteAgent({ ...agent, name: "edge2" });
    await flush();
    expect(persistAgent).toHaveBeenCalledWith(
      expect.objectContaining({ name: "edge2", favoriteConnections: ["d1"] })
    );
  });

  it("reorderRemoteAgents toasts on a rejected persist", async () => {
    vi.mocked(reorderAgents).mockRejectedValueOnce(new Error("order fail"));
    seedAgentsRegion({ remoteAgents: [makeAgent(), makeAgent()] });
    useAppStore.getState().reorderRemoteAgents(0, 1);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("order fail"));
  });

  it("deleteRemoteAgent toasts on a rejected removal", async () => {
    vi.mocked(removeAgent).mockRejectedValueOnce(new Error("busy"));
    const agent = makeAgent({ name: "gone" });
    seedAgentsRegion({ remoteAgents: [agent] });
    useAppStore.getState().deleteRemoteAgent(agent.id);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("busy"));
  });

  it("deleteRemoteAgent drops the agent's bookmarks from the UI cache only on success (#3562)", async () => {
    const mark = (id: string, scope: string) => ({
      id,
      scope,
      path: `/${id}`,
      name: id,
      createdAt: "2026-09-26T00:00:00Z",
    });
    const agent = makeAgent({ name: "gone" });
    const seed = [
      mark("a", `agent:${agent.id}:local`),
      mark("b", `agent:${agent.id}:docker`),
      mark("c", `agent:${agent.id}x:local`),
      mark("d", "local"),
    ];
    useFileBookmarksStore.setState({ bookmarks: seed, loaded: true });
    seedAgentsRegion({ remoteAgents: [agent] });

    vi.mocked(removeAgent).mockRejectedValueOnce(new Error("busy"));
    useAppStore.getState().deleteRemoteAgent(agent.id);
    await flush();
    expect(useFileBookmarksStore.getState().bookmarks).toHaveLength(4);

    useAppStore.getState().deleteRemoteAgent(agent.id);
    await flush();
    expect(useFileBookmarksStore.getState().bookmarks.map((b) => b.id)).toEqual(["c", "d"]);
  });

  // Not silent: the action rejects so its caller reports the failure once —
  // one error for a single stop, one summary for a bulk action (#5278).
  it("disconnectRemoteAgent rejects on a rejected disconnect and leaves the toast to its caller", async () => {
    vi.mocked(disconnectAgent).mockRejectedValueOnce(new Error("hung"));
    await expect(useAppStore.getState().disconnectRemoteAgent(AGENT_ID)).rejects.toThrow("hung");
    await flush();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refreshAgentSessions toasts on a rejected list", async () => {
    vi.mocked(listAgentSessions).mockRejectedValueOnce(new Error("no route"));
    await useAppStore.getState().refreshAgentSessions(AGENT_ID);
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("no route"));
  });

  // #10048, #10070: a reply missing its lists threw a TypeError whose raw
  // text ("Cannot read properties of undefined") became the toast's reason.
  it("refreshAgentSessions words a malformed reply plainly, not as the raw exception", async () => {
    vi.mocked(listAgentConnections).mockResolvedValueOnce(
      [] as unknown as Awaited<ReturnType<typeof listAgentConnections>>
    );
    await useAppStore.getState().refreshAgentSessions(AGENT_ID);
    await flush();
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't load agent sessions — termiHub ran into an unexpected problem."
    );
    expect(toastError).not.toHaveBeenCalledWith(expect.stringContaining("Cannot read"));
  });

  it("saveAgentDef toasts on a rejected save", async () => {
    vi.mocked(saveAgentDefinition).mockRejectedValueOnce(new Error("denied"));
    await useAppStore.getState().saveAgentDef(AGENT_ID, {
      name: "x",
      type: "shell",
      config: {},
      persistent: false,
      folder_id: null,
      terminal_options: null,
      icon: null,
      icon_color: null,
      icon_emoji: null,
      description: null,
    });
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("denied"));
  });

  it("deleteAgentDef toasts on a rejected delete", async () => {
    vi.mocked(deleteAgentDefinition).mockRejectedValueOnce(new Error("missing"));
    await useAppStore.getState().deleteAgentDef(AGENT_ID, "def-1");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("missing"));
  });

  it("updateAgentDef toasts on a rejected update", async () => {
    vi.mocked(updateAgentDefinition).mockRejectedValueOnce(new Error("stale"));
    await useAppStore.getState().updateAgentDef(AGENT_ID, { id: "def-1", name: "y" });
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("stale"));
  });

  it("deleteAgentFolder toasts on a rejected delete", async () => {
    vi.mocked(deleteAgentFolder).mockRejectedValueOnce(new Error("locked"));
    await useAppStore.getState().deleteAgentFolder(AGENT_ID, "folder-1");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("locked"));
  });
});

describe("#1472 — workspace and session mutating actions surface errors", () => {
  it("duplicateWorkspaceInBackend toasts on a rejected duplicate", async () => {
    vi.mocked(duplicateWorkspace).mockRejectedValueOnce(new Error("copy fail"));
    await useAppStore.getState().duplicateWorkspaceInBackend("ws-1");
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("copy fail"));
  });

  it("saveLastSession toasts on a rejected save", async () => {
    vi.mocked(saveLastSession).mockRejectedValueOnce(new Error("write fail"));
    await useAppStore.getState().saveLastSession();
    await flush();
    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining("write fail"),
      expect.objectContaining({ id: "last-session-save-error" })
    );
  });

  it("clearLastSession toasts on a rejected clear", async () => {
    vi.mocked(clearLastSession).mockRejectedValueOnce(new Error("clear fail"));
    await useAppStore.getState().clearLastSession();
    await flush();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("clear fail"));
  });
});

describe("#7237 — an agent's favorites follow the definitions it reports", () => {
  const shellDef = (id: string, name = `def ${id}`) => ({
    id,
    name,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
  });
  const look = (name: string) => ({ name, sessionType: "shell" });

  it("refreshAgentSessions drops a starred one the agent no longer has and refreshes the rest", async () => {
    const agent = makeAgent({
      favoriteConnections: ["gone", "d1"],
      favoriteConnectionDetails: { gone: look("def gone"), d1: look("old name") },
    });
    seedAgentsRegion({ remoteAgents: [agent] });
    vi.mocked(listAgentConnections).mockResolvedValueOnce({
      connections: [shellDef("d1", "new name")],
      folders: [],
    });
    vi.mocked(persistAgent).mockClear();
    await useAppStore.getState().refreshAgentSessions(agent.id);
    await flush();
    expect(persistAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: agent.id,
        favoriteConnections: ["d1"],
        favoriteConnectionDetails: { d1: look("new name") },
      })
    );
  });

  it("refreshAgentSessions saves nothing while the favorites are current", async () => {
    const agent = makeAgent({
      favoriteConnections: ["d1"],
      favoriteConnectionDetails: { d1: look("def d1") },
    });
    seedAgentsRegion({ remoteAgents: [agent] });
    vi.mocked(listAgentConnections).mockResolvedValueOnce({
      connections: [shellDef("d1")],
      folders: [],
    });
    vi.mocked(persistAgent).mockClear();
    await useAppStore.getState().refreshAgentSessions(agent.id);
    await flush();
    expect(persistAgent).not.toHaveBeenCalled();
  });

  it("deleteAgentDef unstars the deleted connection", async () => {
    const agent = makeAgent({
      favoriteConnections: ["d1", "d2"],
      favoriteConnectionDetails: { d1: look("def d1"), d2: look("def d2") },
    });
    seedAgentsRegion({
      remoteAgents: [agent],
      agentDefinitions: { [agent.id]: [shellDef("d1"), shellDef("d2")] },
    });
    vi.mocked(persistAgent).mockClear();
    await useAppStore.getState().deleteAgentDef(agent.id, "d1");
    await flush();
    expect(persistAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        favoriteConnections: ["d2"],
        favoriteConnectionDetails: { d2: look("def d2") },
      })
    );
  });

  it("updateAgentDef refreshes a starred connection's kept look", async () => {
    const agent = makeAgent({
      favoriteConnections: ["d1"],
      favoriteConnectionDetails: { d1: look("def d1") },
    });
    seedAgentsRegion({
      remoteAgents: [agent],
      agentDefinitions: { [agent.id]: [shellDef("d1")] },
    });
    vi.mocked(updateAgentDefinition).mockResolvedValueOnce({
      ...shellDef("d1", "renamed"),
      iconEmoji: "🔧",
    });
    vi.mocked(persistAgent).mockClear();
    await useAppStore.getState().updateAgentDef(agent.id, { id: "d1", name: "renamed" });
    await flush();
    expect(persistAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        favoriteConnectionDetails: {
          d1: { name: "renamed", sessionType: "shell", iconEmoji: "🔧" },
        },
      })
    );
  });
});
