/**
 * Regression tests from the workspace save/restore audit (#1146) —
 * the launch side.
 *
 * `launchWorkspace` treated a failed load (catch → console.error) and an
 * empty build (`builtGroups.length === 0` → silent `return`) as no-ops. A user
 * who launches a workspace whose connections were deleted got nothing and no
 * explanation, indistinguishable from "nothing happened". These tests pin that
 * both paths now surface user feedback via the shared toast hub.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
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

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([])),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(() => Promise.resolve()),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve("")),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    failure(f: ToastFailure) {
      return failureTo(this.error, f);
    },
    info: vi.fn(),
    loading: vi.fn(),
    promise: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { useAppStore } from "./appStore";
import { loadWorkspace as apiLoadWorkspace } from "@/services/workspaceApi";
import { toast } from "@/components/ui";
import type { WorkspaceDefinition } from "@/types/workspace";

const mockLoad = vi.mocked(apiLoadWorkspace);
const mockToast = vi.mocked(toast);

describe("appStore — launchWorkspace failure feedback (#1146)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("surfaces an error toast when the workspace fails to load", async () => {
    mockLoad.mockRejectedValueOnce(new Error("boom"));

    await useAppStore.getState().launchWorkspace("ws-1");

    expect(mockToast.error).toHaveBeenCalledTimes(1);
    expect(mockToast.error.mock.calls[0][0]).toMatch(/launch/i);
  });

  it("surfaces a notice when the workspace has no launchable tabs", async () => {
    // A workspace whose only tab group has no tabs builds zero groups.
    const definition: WorkspaceDefinition = {
      id: "ws-empty",
      name: "Deleted Everything",
      tabGroups: [{ name: "Group 1", layout: { type: "leaf", tabs: [] } }],
    };
    mockLoad.mockResolvedValueOnce(definition);

    await useAppStore.getState().launchWorkspace("ws-empty");

    expect(mockToast.info).toHaveBeenCalledTimes(1);
    // Names the workspace so the user knows which launch produced nothing.
    expect(mockToast.info.mock.calls[0][0]).toMatch(/Deleted Everything/);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("stays silent on a successful launch that opens tabs", async () => {
    const definition: WorkspaceDefinition = {
      id: "ws-ok",
      name: "Good",
      tabGroups: [
        {
          name: "Group 1",
          layout: { type: "leaf", tabs: [{ inlineConfig: { type: "shell", config: {} } }] },
        },
      ],
    };
    mockLoad.mockResolvedValueOnce(definition);

    await useAppStore.getState().launchWorkspace("ws-ok");

    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockToast.info).not.toHaveBeenCalled();
  });

  it("labels the placed tabs as a launch of the named workspace (#9799)", async () => {
    mockLoad.mockResolvedValueOnce({
      id: "ws-ok",
      name: "Prod",
      tabGroups: [
        {
          name: "Group 1",
          layout: { type: "leaf", tabs: [{ inlineConfig: { type: "shell", config: {} } }] },
        },
      ],
    });
    const beginRestoreCohort = vi.fn();
    useAppStore.setState({ beginRestoreCohort });

    await useAppStore.getState().launchWorkspace("ws-ok");

    expect(beginRestoreCohort).toHaveBeenCalledTimes(1);
    expect(beginRestoreCohort.mock.calls[0][2]).toEqual({
      label: { kind: "launch", name: "Prod" },
    });
  });

  it("says why nothing opened and offers the workspace's editor (#9277)", async () => {
    mockLoad.mockResolvedValueOnce({
      id: "ws-empty",
      name: "Deleted Everything",
      tabGroups: [{ name: "Group 1", layout: { type: "leaf", tabs: [] } }],
    });
    const openWorkspaceEditorTab = vi.fn();
    useAppStore.setState({ openWorkspaceEditorTab });

    await useAppStore.getState().launchWorkspace("ws-empty");

    const [title, options] = mockToast.info.mock.calls[0];
    expect(title).toBe("Workspace “Deleted Everything” had no launchable tabs");
    expect(options?.description).toBe("It has no tabs.");
    expect(options?.action?.label).toBe("Edit workspace");
    options!.action!.onClick();
    expect(openWorkspaceEditorTab).toHaveBeenCalledWith("ws-empty");
  });

  it("names deleted connections as the reason, in one toast (#9277)", async () => {
    const browser = (ref: string) => ({ kind: "file-browser", connectionRef: ref, title: ref });
    mockLoad.mockResolvedValueOnce({
      id: "ws-gone",
      name: "Gone",
      tabGroups: [
        { name: "Group 1", layout: { type: "leaf", tabs: [browser("a"), browser("b")] } },
      ],
    });

    await useAppStore.getState().launchWorkspace("ws-gone");

    expect(mockToast.info).toHaveBeenCalledTimes(1);
    expect(mockToast.info.mock.calls[0][1]?.description).toBe("Its 2 connections were deleted.");
  });
});

describe("appStore — a launch during a launch (#9276)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      workspaces: [
        { id: "ws-1", name: "Dev", connectionCount: 1 },
        { id: "ws-2", name: "Prod", connectionCount: 1 },
      ],
    });
    vi.clearAllMocks();
  });

  it("says the second launch was ignored, naming the one still launching", async () => {
    let resolve!: (definition: WorkspaceDefinition) => void;
    mockLoad.mockReturnValueOnce(new Promise((res) => (resolve = res)));
    const first = useAppStore.getState().launchWorkspace("ws-1");

    await useAppStore.getState().launchWorkspace("ws-2");

    expect(mockLoad).toHaveBeenCalledTimes(1);
    expect(mockToast.info).toHaveBeenCalledWith(
      "“Dev” is still launching",
      expect.objectContaining({ id: "workspace-still-launching" })
    );
    resolve({ id: "ws-1", name: "Dev", tabGroups: [] });
    await first;
  });

  it("refuses a requested launch before any confirm, and says so", async () => {
    useAppStore.setState({ launchingWorkspaceId: "ws-1" });

    useAppStore.getState().requestLaunchWorkspace("ws-2", { revert: true });

    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(mockToast.info).toHaveBeenCalledWith("“Dev” is still launching", expect.anything());
  });
});
