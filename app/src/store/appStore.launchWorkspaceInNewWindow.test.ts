/**
 * "Open in new window" (#9152): switching workspaces always threw the open
 * tabs away. `launchWorkspaceInNewWindow` opens each saved window of the
 * workspace as a new window, seeded through the multi-window restore payload,
 * and leaves this window's tabs and sessions running.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { CredentialResolution } from "@/utils/resolveConnectionCredential";

const openWindow = vi.fn((..._args: unknown[]) => Promise.resolve("win-2"));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  openWindow: (...args: unknown[]) => openWindow(...args),
}));

const loadWorkspace = vi.fn();
vi.mock("@/services/workspaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workspaceApi")>()),
  loadWorkspace: (id: string) => loadWorkspace(id),
}));

const teardown = vi.fn();
vi.mock("@/store/restoreHelpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/restoreHelpers")>()),
  teardownAllSessions: (...args: unknown[]) => teardown(...args),
}));

const resolveCredential = vi.fn(
  (..._args: unknown[]): Promise<CredentialResolution> =>
    Promise.resolve({ password: null, usedStoredCredential: false, credentialType: "password" })
);
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: (...args: unknown[]) => resolveCredential(...args),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    promise: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { useAppStore } from "./appStore";
import { getAllTabsAcrossGroupTrees } from "./layoutSelectors";
import { seedLayoutState } from "@/test/layoutState";
import { toast } from "@/components/ui";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { WorkspaceDefinition, WorkspaceTabGroupDef } from "@/types/workspace";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";

setupAgentsRegion();
setupConnectionsRegion();

/** A disconnected agent whose password is saved. */
function savedPasswordAgent(): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Build box",
    config: {
      host: "build.local",
      port: 22,
      username: "user",
      authMethod: "password",
      savePassword: true,
    },
    agentSettings: DEFAULT_AGENT_SETTINGS,
    isExpanded: false,
    connectionState: "disconnected",
  };
}

/** A workspace of one tab on `agent-1`. */
function agentWorkspace(): WorkspaceDefinition {
  return {
    id: "ws-agent",
    name: "Agents",
    tabGroups: [
      {
        name: "g",
        layout: {
          type: "leaf",
          tabs: [{ agentRef: { agentId: "agent-1", definitionId: "def-1" } }],
        },
      },
    ],
  };
}

/** A group of one local terminal titled `title`. */
function group(title: string, windowId?: string): WorkspaceTabGroupDef {
  return {
    name: title,
    layout: {
      type: "leaf",
      tabs: [{ inlineConfig: { type: "local", config: {} }, title }],
    },
    ...(windowId ? { windowId } : {}),
  } as WorkspaceTabGroupDef;
}

/** This window holds one live terminal. */
function seedLiveTab() {
  const tab = {
    id: "t0",
    sessionId: "sess-0",
    title: "here",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p1",
    isActive: true,
  } as TerminalTab;
  const leaf: LeafPanel = { type: "leaf", id: "p1", tabs: [tab], activeTabId: "t0" };
  seedLayoutState({
    rootPanel: leaf,
    activePanelId: "p1",
    activeTabGroupId: "g1",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: leaf, activePanelId: "p1" }],
  });
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
  seedLiveTab();
});

describe("launchWorkspaceInNewWindow (#9152)", () => {
  it("opens the workspace in a new window and keeps this window's sessions", async () => {
    const definition: WorkspaceDefinition = {
      id: "ws-1",
      name: "sshtest",
      tabGroups: [group("a")],
    } as WorkspaceDefinition;
    loadWorkspace.mockResolvedValueOnce(definition);

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-1");

    expect(openWindow).toHaveBeenCalledTimes(1);
    const [handoff, restore, , geometry] = openWindow.mock.calls[0];
    expect(handoff).toBeUndefined();
    expect(restore).toEqual({
      tabGroups: [expect.objectContaining({ name: "a" })],
      launch: { connectedAgentIds: [], workspaceName: "sshtest" },
    });
    expect(geometry).toBeUndefined();
    expect(teardown).not.toHaveBeenCalled();
    expect(getAllTabsAcrossGroupTrees().map((t) => t.sessionId)).toEqual(["sess-0"]);
    expect(useAppStore.getState().activeWorkspaceName).toBeNull();
  });

  it("opens one new window per saved window that holds tabs", async () => {
    loadWorkspace.mockResolvedValueOnce({
      id: "ws-1",
      name: "sshtest",
      tabGroups: [group("main"), group("second", "w2")],
      windows: [{ id: "w2", geometry: { x: 10, y: 20, width: 800, height: 600 } }],
    } as unknown as WorkspaceDefinition);

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-1");

    expect(openWindow).toHaveBeenCalledTimes(2);
    expect(openWindow.mock.calls[1][1]).toEqual({
      tabGroups: [expect.objectContaining({ name: "second" })],
      launch: { connectedAgentIds: [], workspaceName: "sshtest" },
    });
    // A saved secondary window opens where it was saved.
    expect(openWindow.mock.calls[1][3]).toEqual({ x: 10, y: 20, width: 800, height: 600 });
  });

  it("opens nothing for an empty workspace and says why", async () => {
    loadWorkspace.mockResolvedValueOnce({ id: "ws-1", name: "empty", tabGroups: [] });

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-1");

    expect(openWindow).not.toHaveBeenCalled();
    // Why, and the way to fix it (#9277).
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      "Workspace “empty” had no launchable tabs",
      expect.objectContaining({
        description: "It has no tabs.",
        action: expect.objectContaining({ label: "Edit workspace" }),
      })
    );
    const openWorkspaceEditorTab = vi.fn();
    useAppStore.setState({ openWorkspaceEditorTab });
    vi.mocked(toast.info).mock.calls[0][1]!.action!.onClick();
    expect(openWorkspaceEditorTab).toHaveBeenCalledWith("ws-1");
  });

  it("reports a failure with a retry", async () => {
    loadWorkspace.mockRejectedValueOnce(new Error("boom"));

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-1");

    expect(vi.mocked(toast.failure)).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't open workspace in a new window" })
    );
    expect(getAllTabsAcrossGroupTrees().map((t) => t.sessionId)).toEqual(["sess-0"]);
    // Retry opens it in a new window again, not as a Launch.
    loadWorkspace.mockResolvedValueOnce({ id: "ws-1", name: "sshtest", tabGroups: [group("a")] });
    const [{ retry }] = vi.mocked(toast.failure).mock.calls[0] as unknown as [
      { retry: () => void },
    ];
    retry();
    await vi.waitFor(() => expect(openWindow).toHaveBeenCalledTimes(1));
    expect(teardown).not.toHaveBeenCalled();
  });
});

describe("launchWorkspaceInNewWindow runs the same launch preparation as Launch (#9800)", () => {
  it("connects a referenced agent with saved credentials and hands the new window that set", async () => {
    loadWorkspace.mockResolvedValueOnce(agentWorkspace());
    seedAgentsRegion({ remoteAgents: [savedPasswordAgent()] });
    resolveCredential.mockResolvedValueOnce({
      password: "s3cret",
      usedStoredCredential: true,
      credentialType: "password",
    });
    const connectRemoteAgent = vi.fn(() => Promise.resolve());
    const refreshAgentSessions = vi.fn(() => Promise.resolve());
    useAppStore.setState({ connectRemoteAgent, refreshAgentSessions });

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-agent");

    expect(connectRemoteAgent).toHaveBeenCalledWith("agent-1", "s3cret");
    expect(refreshAgentSessions).toHaveBeenCalledWith("agent-1");
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow.mock.calls[0][1]).toEqual({
      tabGroups: [expect.objectContaining({ name: "g" })],
      launch: { connectedAgentIds: ["agent-1"], workspaceName: "Agents" },
    });
  });

  it("asks once to unlock a locked store, and opens nothing when the unlock is cancelled", async () => {
    loadWorkspace.mockResolvedValueOnce(agentWorkspace());
    seedAgentsRegion({ remoteAgents: [savedPasswordAgent()] });
    const requestUnlock = vi.fn(() => Promise.resolve(false));
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
      requestUnlock,
    });

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-agent");

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
    expect(resolveCredential).not.toHaveBeenCalled();
    // The cancel is said, not silent.
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      "Launch of “Agents” canceled",
      expect.objectContaining({ id: "workspace-launch-canceled" })
    );
    expect(useAppStore.getState().launchingWorkspaceId).toBeNull();
  });

  it("asks to unlock for a saved connection that reads a stored secret", async () => {
    loadWorkspace.mockResolvedValueOnce({
      id: "ws-conn",
      name: "Conn",
      tabGroups: [{ name: "g", layout: { type: "leaf", tabs: [{ connectionRef: "conn-1" }] } }],
    });
    seedConnectionsRegion({
      connections: [
        {
          id: "conn-1",
          name: "SSH box",
          config: { type: "ssh", config: { authMethod: "password", savePassword: true } },
          folderId: null,
        },
      ],
    });
    const requestUnlock = vi.fn(() => Promise.resolve(true));
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "locked" },
      requestUnlock,
    });

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-conn");

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow.mock.calls[0][1]).toEqual(
      expect.objectContaining({ launch: { connectedAgentIds: [], workspaceName: "Conn" } })
    );
  });

  it("shows Launching while it runs and clears it after", async () => {
    let release: (def: WorkspaceDefinition) => void = () => {};
    loadWorkspace.mockReturnValueOnce(
      new Promise<WorkspaceDefinition>((resolve) => {
        release = resolve;
      })
    );

    const done = useAppStore.getState().launchWorkspaceInNewWindow("ws-1");
    expect(useAppStore.getState().launchingWorkspaceId).toBe("ws-1");
    release({ id: "ws-1", name: "sshtest", tabGroups: [group("a")] } as WorkspaceDefinition);
    await done;

    expect(useAppStore.getState().launchingWorkspaceId).toBeNull();
    expect(openWindow).toHaveBeenCalledTimes(1);
  });

  it("is refused while another launch runs", async () => {
    useAppStore.setState({ launchingWorkspaceId: "ws-other" });

    await useAppStore.getState().launchWorkspaceInNewWindow("ws-1");

    expect(loadWorkspace).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ id: "workspace-still-launching" })
    );
    expect(useAppStore.getState().launchingWorkspaceId).toBe("ws-other");
  });
});
