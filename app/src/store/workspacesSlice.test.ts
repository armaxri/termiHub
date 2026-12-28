/**
 * Unit coverage for the workspaces store slice.
 *
 * The cleanly-separable CRUD surface of the workspaces slice (load / save /
 * delete / duplicate) was almost entirely untested (branch coverage ~37%): the
 * layout-entangled `launchWorkspace` / `saveCurrentAsWorkspace` actions live in
 * `appStore` and have their own tests, but the plain backend-list actions did
 * not. These tests drive each directly against `useAppStore` with the workspace
 * IPC wrappers mocked, pinning both the success mutation and the error branch
 * (rethrow + no local mutation for save/delete, swallow+toast for load/duplicate).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";

import type { WorkspaceDefinition, WorkspaceSummary } from "@/types/workspace";

const { toastSuccess, toastError, toastInfo } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@/components/ui", () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
    failure: (f: ToastFailure) => failureTo(toastError, f),
    loading: vi.fn(() => "toast-id"),
    info: toastInfo,
    dismiss: vi.fn(),
  },
}));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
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

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([])),
  loadWorkspace: vi.fn(() => Promise.resolve({})),
  saveWorkspace: vi.fn(() => Promise.resolve()),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve("ws-copy")),
  setActiveWorkspace: vi.fn(() => Promise.resolve()),
  getActiveWorkspace: vi.fn(() => Promise.resolve(null)),
}));

import { useAppStore } from "./appStore";
import {
  getWorkspaces as apiGetWorkspaces,
  saveWorkspace as apiSaveWorkspace,
  deleteWorkspace as apiDeleteWorkspace,
  duplicateWorkspace as apiDuplicateWorkspace,
  setActiveWorkspace as apiSetActiveWorkspace,
  getActiveWorkspace as apiGetActiveWorkspace,
} from "@/services/workspaceApi";
import { getActiveWorkspace, setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { openLayoutKey, workspaceLayoutKey } from "@/utils/workspaceLayoutKey";
import { getComposedLayout } from "./layoutHelpers";
import { currentConnectionsView } from "./connectionsBridge";
import { holdUnloadedWorkspace, UNLOADED_WORKSPACE_SAVE_REFUSED } from "./unloadedWorkspaces";

/** The open tabs keyed the way the active workspace's baseline is compared with. */
const liveKey = () => {
  const state = useAppStore.getState();
  return openLayoutKey(
    getComposedLayout(state),
    currentConnectionsView().connections,
    state.tabColors
  );
};

/** The options of the last info toast (the Undo offer). */
const lastInfoToast = () => {
  const call = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as
    | [string, { description?: string; testId?: string; action: { onClick: () => void } }]
    | undefined;
  if (!call) throw new Error("no info toast");
  return { message: call[0], ...call[1] };
};

/** How many tabs the composed layout holds. */
const tabCount = () => getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs).length;

function summary(id: string, name: string): WorkspaceSummary {
  return { id, name, connectionCount: 0 };
}

function definition(id: string, name: string): WorkspaceDefinition {
  return {
    id,
    name,
    tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [] } }],
  };
}

describe("workspaces slice", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("loadWorkspaces", () => {
    it("populates the summaries list from the backend", async () => {
      vi.mocked(apiGetWorkspaces).mockResolvedValueOnce([
        summary("ws-1", "A"),
        summary("ws-2", "B"),
      ]);

      await useAppStore.getState().loadWorkspaces();

      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-1", "ws-2"]);
    });

    it("swallows a backend failure and leaves state untouched (read-only load)", async () => {
      useAppStore.setState({ workspaces: [summary("keep", "K")] });
      vi.mocked(apiGetWorkspaces).mockRejectedValueOnce(new Error("boom"));

      await expect(useAppStore.getState().loadWorkspaces()).resolves.toBeUndefined();

      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["keep"]);
    });
  });

  describe("saveWorkspaceToBackend", () => {
    it("persists then refreshes the summaries list", async () => {
      vi.mocked(apiGetWorkspaces).mockResolvedValueOnce([summary("ws-1", "Saved")]);

      await useAppStore.getState().saveWorkspaceToBackend(definition("ws-1", "Saved"));

      expect(apiSaveWorkspace).toHaveBeenCalledTimes(1);
      expect(apiGetWorkspaces).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-1"]);
    });

    it("rethrows on failure and does not refresh the list", async () => {
      vi.mocked(apiSaveWorkspace).mockRejectedValueOnce(new Error("save failed"));

      await expect(
        useAppStore.getState().saveWorkspaceToBackend(definition("ws-1", "Saved"))
      ).rejects.toThrow("save failed");

      expect(apiGetWorkspaces).not.toHaveBeenCalled();
    });

    it("a save of the active workspace becomes what its open tabs are compared with (#8956)", async () => {
      useAppStore.setState({ activeWorkspaceBaseline: { id: "ws-1", key: "old" } });
      const saved: WorkspaceDefinition = {
        ...definition("ws-1", "Saved"),
        tabGroups: [
          { name: "Main", layout: { type: "leaf", tabs: [] } },
          { name: "Other window", windowId: "w2", layout: { type: "leaf", tabs: [] } },
        ],
      };

      await useAppStore.getState().saveWorkspaceToBackend(saved);

      // Only this window's groups count.
      expect(useAppStore.getState().activeWorkspaceBaseline).toEqual({
        id: "ws-1",
        key: workspaceLayoutKey([saved.tabGroups[0]]),
      });
    });

    it("refuses to write over a workspace an editor has not loaded (#8958)", async () => {
      const release = holdUnloadedWorkspace("ws-1");
      try {
        await expect(
          useAppStore.getState().saveWorkspaceToBackend(definition("ws-1", "Draft"))
        ).rejects.toThrow(UNLOADED_WORKSPACE_SAVE_REFUSED);
        expect(apiSaveWorkspace).not.toHaveBeenCalled();

        // Unless the user agreed to replace it.
        await useAppStore
          .getState()
          .saveWorkspaceToBackend(definition("ws-1", "Draft"), { replaceUnloaded: true });
        expect(apiSaveWorkspace).toHaveBeenCalledTimes(1);
      } finally {
        release();
      }
    });

    it("a save of another workspace leaves the active one's baseline alone", async () => {
      useAppStore.setState({ activeWorkspaceBaseline: { id: "ws-1", key: "old" } });
      await useAppStore.getState().saveWorkspaceToBackend(definition("ws-2", "Other"));
      expect(useAppStore.getState().activeWorkspaceBaseline).toEqual({ id: "ws-1", key: "old" });
    });
  });

  describe("deleteWorkspaceFromBackend", () => {
    it("removes the workspace locally only after the backend delete resolves", async () => {
      useAppStore.setState({ workspaces: [summary("ws-1", "A"), summary("ws-2", "B")] });

      await useAppStore.getState().deleteWorkspaceFromBackend("ws-1");

      expect(apiDeleteWorkspace).toHaveBeenCalledWith("ws-1");
      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-2"]);
    });

    it("rethrows and keeps the workspace when the backend delete fails", async () => {
      useAppStore.setState({ workspaces: [summary("ws-1", "A")] });
      vi.mocked(apiDeleteWorkspace).mockRejectedValueOnce(new Error("delete failed"));

      await expect(useAppStore.getState().deleteWorkspaceFromBackend("ws-1")).rejects.toThrow(
        "delete failed"
      );

      // No optimistic removal — the item is still present so the caller can surface the error.
      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-1"]);
    });
  });

  describe("duplicateWorkspaceInBackend", () => {
    it("duplicates and refreshes without a success toast", async () => {
      vi.mocked(apiGetWorkspaces).mockResolvedValueOnce([
        summary("ws-1", "A"),
        summary("ws-copy", "A copy"),
      ]);

      await useAppStore.getState().duplicateWorkspaceInBackend("ws-1");

      expect(apiDuplicateWorkspace).toHaveBeenCalledWith("ws-1");
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["ws-1", "ws-copy"]);
    });

    it("toasts an error and does NOT rethrow when the backend duplicate fails", async () => {
      vi.mocked(apiDuplicateWorkspace).mockRejectedValueOnce(new Error("dup failed"));

      // duplicate is a convenience action — it surfaces the failure as a toast and
      // resolves (does not reject), unlike save/delete.
      await expect(
        useAppStore.getState().duplicateWorkspaceInBackend("ws-1")
      ).resolves.toBeUndefined();

      expect(toastError).toHaveBeenCalledWith("Couldn't duplicate workspace — dup failed");
      expect(apiGetWorkspaces).not.toHaveBeenCalled();
    });
  });

  // Every action stringifies the rejection via `err instanceof Error ? err.message
  // : String(err)`. The Error side is covered above; these pin the non-Error side
  // (a raw string rejection) so both branches of that guard are exercised.
  describe("non-Error rejections stringify via the String(err) branch", () => {
    it("loadWorkspaces swallows a non-Error rejection", async () => {
      useAppStore.setState({ workspaces: [summary("keep", "K")] });
      vi.mocked(apiGetWorkspaces).mockRejectedValueOnce("raw string failure");

      await expect(useAppStore.getState().loadWorkspaces()).resolves.toBeUndefined();
      expect(useAppStore.getState().workspaces.map((w) => w.id)).toEqual(["keep"]);
    });

    it("saveWorkspaceToBackend rethrows a non-Error rejection", async () => {
      vi.mocked(apiSaveWorkspace).mockRejectedValueOnce("raw string failure");

      await expect(
        useAppStore.getState().saveWorkspaceToBackend(definition("ws-1", "Saved"))
      ).rejects.toBe("raw string failure");
    });

    it("duplicateWorkspaceInBackend toasts a String(err) for a non-Error rejection", async () => {
      vi.mocked(apiDuplicateWorkspace).mockRejectedValueOnce("raw string failure");

      await expect(
        useAppStore.getState().duplicateWorkspaceInBackend("ws-1")
      ).resolves.toBeUndefined();
      expect(toastError).toHaveBeenCalledWith("Couldn't duplicate workspace — raw string failure");
    });
  });

  // #8543: leaving the active workspace clears it and its overrides; the tabs stay.
  describe("leaveWorkspace", () => {
    const SSHTEST = { id: "ws-1", name: "sshtest", settings: { theme: "light" } };

    afterEach(() => setActiveWorkspaceLocal(null));

    it("clears the active workspace and its overrides, keeping the tabs", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      useAppStore.setState({ activeWorkspaceName: "sshtest" });
      useAppStore.getState().addTab("shell", "local", { type: "local", config: {} });
      const tabsBefore = tabCount();

      await useAppStore.getState().leaveWorkspace();

      expect(apiSetActiveWorkspace).toHaveBeenCalledWith(null);
      expect(getActiveWorkspace()).toBeNull();
      expect(useAppStore.getState().activeWorkspaceName).toBeNull();
      expect(tabCount()).toBe(tabsBefore);
      expect(tabsBefore).toBe(1);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("does nothing while no workspace is active", async () => {
      await useAppStore.getState().leaveWorkspace();
      expect(apiSetActiveWorkspace).not.toHaveBeenCalled();
    });

    it("keeps the workspace active and says so when the backend refuses", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      useAppStore.setState({ activeWorkspaceName: "sshtest" });
      vi.mocked(apiSetActiveWorkspace).mockRejectedValueOnce(new Error("disk full"));

      await useAppStore.getState().leaveWorkspace();

      expect(getActiveWorkspace()).toEqual(SSHTEST);
      expect(useAppStore.getState().activeWorkspaceName).toBe("sshtest");
      expect(apiGetActiveWorkspace).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Couldn't leave workspace “sshtest” — disk full");
      expect(toastInfo).not.toHaveBeenCalled();
    });

    // #9801: Leave offers the shared Undo; Undo re-activates without relaunching.
    it("offers Undo, with no changed line while the tabs match the saved workspace", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      const baseline = { id: "ws-1", key: liveKey() };
      useAppStore.setState({ activeWorkspaceName: "sshtest", activeWorkspaceBaseline: baseline });

      await useAppStore.getState().leaveWorkspace();

      const offer = lastInfoToast();
      expect(offer.message).toBe("Left workspace “sshtest”");
      expect(offer.description).toBeUndefined();
      expect(offer.testId).toBe("workspace-left-toast");
    });

    it("says the changes weren't saved when the workspace was changed", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      useAppStore.setState({
        activeWorkspaceName: "sshtest",
        activeWorkspaceBaseline: { id: "ws-1", key: "saved-layout" },
      });

      await useAppStore.getState().leaveWorkspace();

      expect(lastInfoToast().description).toBe("Your changes to its tabs weren't saved into it.");
    });

    it("Undo re-activates the workspace and puts its baseline back, keeping the tabs", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      const baseline = { id: "ws-1", key: "saved-layout" };
      useAppStore.setState({ activeWorkspaceName: "sshtest", activeWorkspaceBaseline: baseline });
      useAppStore.getState().addTab("shell", "local", { type: "local", config: {} });
      await useAppStore.getState().leaveWorkspace();
      expect(useAppStore.getState().activeWorkspaceBaseline).toBeNull();
      vi.mocked(apiGetActiveWorkspace).mockResolvedValueOnce(SSHTEST);

      lastInfoToast().action.onClick();
      await vi.waitFor(() => expect(useAppStore.getState().activeWorkspaceName).toBe("sshtest"));

      expect(apiSetActiveWorkspace).toHaveBeenLastCalledWith("ws-1");
      expect(getActiveWorkspace()).toEqual(SSHTEST);
      expect(useAppStore.getState().activeWorkspaceBaseline).toEqual(baseline);
      expect(tabCount()).toBe(1);
    });

    it("Undo does nothing once another workspace is active", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      useAppStore.setState({ activeWorkspaceName: "sshtest" });
      await useAppStore.getState().leaveWorkspace();
      useAppStore.setState({ activeWorkspaceName: "other" });
      vi.mocked(apiSetActiveWorkspace).mockClear();

      lastInfoToast().action.onClick();
      await Promise.resolve();

      expect(apiSetActiveWorkspace).not.toHaveBeenCalled();
      expect(useAppStore.getState().activeWorkspaceName).toBe("other");
    });

    it("says so when Undo cannot re-activate the workspace", async () => {
      setActiveWorkspaceLocal(SSHTEST);
      useAppStore.setState({ activeWorkspaceName: "sshtest" });
      await useAppStore.getState().leaveWorkspace();
      vi.mocked(apiSetActiveWorkspace).mockRejectedValueOnce(new Error("disk full"));

      lastInfoToast().action.onClick();

      await vi.waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Couldn't return to workspace “sshtest” — disk full"
        )
      );
      expect(useAppStore.getState().activeWorkspaceName).toBeNull();
    });

    it("finds the workspace by name when only its name is known", async () => {
      useAppStore.setState({
        activeWorkspaceName: "sshtest",
        workspaces: [summary("ws-1", "sshtest")],
      });

      await useAppStore.getState().leaveWorkspace();
      lastInfoToast().action.onClick();

      await vi.waitFor(() => expect(apiSetActiveWorkspace).toHaveBeenLastCalledWith("ws-1"));
    });

    it("leaves without an Undo offer when the workspace cannot be found", async () => {
      useAppStore.setState({ activeWorkspaceName: "gone" });

      await useAppStore.getState().leaveWorkspace();

      expect(useAppStore.getState().activeWorkspaceName).toBeNull();
      expect(toastInfo).not.toHaveBeenCalled();
    });
  });
});
