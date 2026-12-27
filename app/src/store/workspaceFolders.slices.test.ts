/**
 * The folders of the workspaces slice (#9419): they load with the
 * workspaces, a failure loading them still lists the workspaces, and each
 * change shows at once, is stored through its command, and comes back to what
 * the backend last said when storing fails.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import type { ListFolder } from "@/types/generated/ListFolder";
import type { WorkspaceSummary } from "@/types/workspace";

const api = vi.hoisted(() => ({
  getWorkspaces: vi.fn(),
  listWorkspaceFolders: vi.fn(),
  saveWorkspaceFolders: vi.fn(),
  deleteWorkspaceFolder: vi.fn(),
  moveWorkspacesToFolder: vi.fn(),
  reorderWorkspaces: vi.fn(),
}));
const failure = vi.hoisted(() => vi.fn());

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/workspaceApi", async () => {
  const actual =
    await vi.importActual<typeof import("@/services/workspaceApi")>("@/services/workspaceApi");
  return { ...actual, ...api };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { loading: vi.fn(() => "toast-id"), success: vi.fn(), dismiss: vi.fn(), failure },
  };
});

import { useAppStore } from "./appStore";

const folder = (id: string, name: string, parentId: string | null = null): ListFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});

const workspaces: WorkspaceSummary[] = [
  { id: "ws-1", name: "Prod", connectionCount: 1 },
  { id: "ws-2", name: "Home", connectionCount: 1, folderId: "f1" },
];

const actions = () => useAppStore.getState().workspaceFolderActions;

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  failure.mockReset();
  api.getWorkspaces.mockResolvedValue(workspaces);
  api.listWorkspaceFolders.mockResolvedValue([folder("f1", "Acme")]);
  for (const mock of [
    api.saveWorkspaceFolders,
    api.deleteWorkspaceFolder,
    api.moveWorkspacesToFolder,
    api.reorderWorkspaces,
  ])
    mock.mockResolvedValue(undefined);
  useAppStore.setState({ workspaces, workspaceFolders: [folder("f1", "Acme")] });
});

describe("workspace folders in the store (#9419)", () => {
  it("loads the folders with the workspaces", async () => {
    useAppStore.setState({ workspaces: [], workspaceFolders: [] });
    await useAppStore.getState().loadWorkspaces();
    expect(useAppStore.getState().workspaces).toEqual(workspaces);
    expect(useAppStore.getState().workspaceFolders).toEqual([folder("f1", "Acme")]);
  });

  it("still lists the workspaces when the folders fail to load", async () => {
    useAppStore.setState({ workspaces: [], workspaceFolders: [] });
    api.listWorkspaceFolders.mockRejectedValue(new Error("boom"));
    await useAppStore.getState().loadWorkspaces();
    expect(useAppStore.getState().workspaces).toEqual(workspaces);
    expect(useAppStore.getState().workspaceFolders).toEqual([]);
  });

  it("creates a folder at once and stores the whole list", async () => {
    const id = await actions().add("Beta", null);
    const shown = useAppStore.getState().workspaceFolders;
    expect(shown.map((f) => f.name)).toEqual(["Acme", "Beta"]);
    expect(shown[1].id).toBe(id);
    expect(id).toMatch(/^workspace-folder/);
    expect(api.saveWorkspaceFolders).toHaveBeenCalledWith(shown);
  });

  it("moves a workspace into a folder at once and stores it", () => {
    actions().moveItemsToFolder(["ws-1"], "f1");
    expect(useAppStore.getState().workspaces[0].folderId).toBe("f1");
    expect(api.moveWorkspacesToFolder).toHaveBeenCalledWith(["ws-1"], "f1");
  });

  it("puts back what is stored and says why when a move cannot be stored", async () => {
    api.moveWorkspacesToFolder.mockRejectedValue(new Error("disk full"));
    actions().moveItemsToFolder(["ws-1"], "f1");
    await vi.waitFor(() => expect(failure).toHaveBeenCalled());
    expect(failure.mock.calls[0][0].title).toBe("Couldn't move “Prod”");
    await vi.waitFor(() => expect(useAppStore.getState().workspaces[0].folderId).toBeUndefined());
  });

  it("deletes a folder through its command, then reloads what is stored", async () => {
    api.listWorkspaceFolders.mockResolvedValue([]);
    api.getWorkspaces.mockResolvedValue([workspaces[0], { ...workspaces[1], folderId: undefined }]);
    await actions().remove("f1");
    expect(api.deleteWorkspaceFolder).toHaveBeenCalledWith("f1");
    expect(useAppStore.getState().workspaceFolders).toEqual([]);
    expect(useAppStore.getState().workspaces[1].folderId).toBeUndefined();
  });

  it("sorts the top level by name: folders first, then the workspaces", () => {
    actions().sortByName(null);
    expect(api.reorderWorkspaces).toHaveBeenCalledWith(["ws-1", "ws-2"]);
    expect(api.saveWorkspaceFolders).toHaveBeenCalled();
  });
});
