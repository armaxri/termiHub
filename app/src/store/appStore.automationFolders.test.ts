/**
 * The folders of the Automations list (#7907) in the store: every change shows
 * at once and stores the whole folder list (or the moved automations), a move
 * is refused the way a connection folder's is, and a failed store reloads.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/services/automationApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/automationApi")>()),
  reorderAutomations: vi.fn(() => Promise.resolve()),
  saveAutomationFolders: vi.fn(() => Promise.resolve()),
  moveAutomationsToFolder: vi.fn(() => Promise.resolve()),
  deleteAutomationFolder: vi.fn(() => Promise.resolve()),
  listAutomationFolders: vi.fn(() => Promise.resolve([])),
  listAutomations: vi.fn(() => Promise.resolve([])),
}));

import { useAppStore } from "./appStore";
import { toast } from "@/components/ui";
import {
  deleteAutomationFolder,
  listAutomationFolders,
  listAutomations,
  moveAutomationsToFolder,
  reorderAutomations,
  saveAutomationFolders,
} from "@/services/automationApi";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";

const automation = (id: string, folderId?: string) =>
  ({ id, name: id, tags: [], steps: [], triggers: [], folderId }) as unknown as Automation;
const folder = (id: string, parentId: string | null = null, name = id): AutomationFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});
const state = () => useAppStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    automations: [automation("b"), automation("a", "f1"), automation("c")],
    automationFolders: [folder("f1", null, "Deploy"), folder("f2", "f1", "Nested")],
  });
});

describe("automation folders in the store (#7907)", () => {
  it("creates a folder, open, at the end of its level", async () => {
    const id = await state().addAutomationFolder("Ops", null);
    const created = state().automationFolders.find((f) => f.id === id);
    expect(created).toMatchObject({ name: "Ops", parentId: null, isExpanded: true });
    expect(saveAutomationFolders).toHaveBeenCalledWith(state().automationFolders);
  });

  it("remembers a folder's collapse state", () => {
    state().toggleAutomationFolder("f1");
    expect(state().automationFolders[0].isExpanded).toBe(false);
    expect(saveAutomationFolders).toHaveBeenCalledTimes(1);
    state().setAutomationFoldersExpanded(["f1", "f2"], false);
    expect(state().automationFolders.every((f) => !f.isExpanded)).toBe(true);
  });

  it("renames a folder", () => {
    state().updateAutomationFolder({ ...folder("f2", "f1"), name: "Prod" });
    expect(state().automationFolders[1].name).toBe("Prod");
    expect(saveAutomationFolders).toHaveBeenCalled();
  });

  it("moves automations into a folder and back to the top level", () => {
    state().moveAutomationsToFolder(["b", "a"], "f2");
    expect(state().automations.map((a) => a.folderId)).toEqual(["f2", "f2", undefined]);
    expect(moveAutomationsToFolder).toHaveBeenCalledWith(["b", "a"], "f2");
    state().moveAutomationsToFolder(["b"], null);
    expect(state().automations[0].folderId).toBeUndefined();
    expect(moveAutomationsToFolder).toHaveBeenLastCalledWith(["b"], null);
  });

  it("stores nothing for automations already in that folder", () => {
    state().moveAutomationsToFolder(["a"], "f1");
    expect(moveAutomationsToFolder).not.toHaveBeenCalled();
  });

  it("refuses to move a folder into its own subfolder, with the reason", () => {
    const failure = vi.spyOn(toast, "failure");
    state().moveAutomationFolder("f1", "f2", null);
    expect(state().automationFolders[1].parentId).toBe("f1");
    expect(saveAutomationFolders).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "A folder cannot be moved into itself or one of its subfolders",
      })
    );
  });

  it("moves a folder to the top level", () => {
    state().moveAutomationFolder("f2", null, null);
    expect(state().automationFolders.find((f) => f.id === "f2")?.parentId).toBeNull();
    expect(saveAutomationFolders).toHaveBeenCalled();
  });

  it("sorts a level by name: its folders and its automations", () => {
    useAppStore.setState({
      automationFolders: [folder("z", null, "Zeta"), folder("y", null, "Alpha")],
    });
    state().sortAutomationFolderByName(null);
    expect(state().automationFolders.map((f) => f.name)).toEqual(["Alpha", "Zeta"]);
    // b and c are at the top level; a is in a folder that is gone, so it is too.
    expect(state().automations.map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(reorderAutomations).toHaveBeenCalledWith(["a", "b", "c"]);
  });

  it("deletes a folder in the backend and reloads the list", async () => {
    await state().deleteAutomationFolder("f1");
    expect(deleteAutomationFolder).toHaveBeenCalledWith("f1");
    expect(listAutomations).toHaveBeenCalled();
    expect(listAutomationFolders).toHaveBeenCalled();
  });

  it("reloads from disk and says so when storing fails", async () => {
    vi.mocked(saveAutomationFolders).mockRejectedValueOnce(new Error("disk full"));
    const failure = vi.spyOn(toast, "failure");
    await state().addAutomationFolder("Ops", null);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't create folder “Ops”" })
    );
    expect(listAutomationFolders).toHaveBeenCalled();
  });
  it("loads the folders, and keeps an empty list for an answer that is not a list", async () => {
    vi.mocked(listAutomationFolders).mockResolvedValueOnce([folder("x")]);
    await state().loadAutomationFolders();
    expect(state().automationFolders.map((f) => f.id)).toEqual(["x"]);
    vi.mocked(listAutomationFolders).mockResolvedValueOnce(null as unknown as AutomationFolder[]);
    await state().loadAutomationFolders();
    expect(state().automationFolders).toEqual([]);
  });

  it("keeps the folders it has when loading them fails", async () => {
    vi.mocked(listAutomationFolders).mockRejectedValueOnce(new Error("gone"));
    await state().loadAutomationFolders();
    expect(state().automationFolders.map((f) => f.id)).toEqual(["f1", "f2"]);
  });

  it("offers Undo after a folder move, and Undo puts it back", async () => {
    const info = vi.spyOn(toast, "info");
    state().moveAutomationFolder("f2", null, null);
    await vi.waitFor(() => expect(info).toHaveBeenCalled());
    const [message, opts] = info.mock.calls[0];
    expect(message).toBe("Moved “Nested”");
    (opts as { action: { onClick: () => void } }).action.onClick();
    expect(state().automationFolders.find((f) => f.id === "f2")?.parentId).toBe("f1");
    // The move back offers no Undo of its own.
    await Promise.resolve();
    await Promise.resolve();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a folder dropped where it already is, or one that is gone", () => {
    state().moveAutomationFolder("f2", "f1", 0);
    state().moveAutomationFolder("nope", null, null);
    expect(saveAutomationFolders).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a move",
      () => state().moveAutomationFolder("f2", null, null),
      "Couldn't move folder “Nested”",
    ],
    [
      "a rename",
      () => state().updateAutomationFolder({ ...folder("f2", "f1"), name: "Prod" }),
      "Couldn't rename folder “Prod”",
    ],
    [
      "a collapse",
      () => state().toggleAutomationFolder("f1"),
      "Couldn't remember the folder state",
    ],
    ["a sort", () => state().sortAutomationFolderByName(null), "Couldn't sort by name"],
  ])("names %s that could not be stored, and reloads", async (_what, change, title) => {
    vi.mocked(saveAutomationFolders).mockRejectedValueOnce(new Error("disk full"));
    const failure = vi.spyOn(toast, "failure");
    change();
    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(expect.objectContaining({ title }))
    );
    expect(listAutomations).toHaveBeenCalled();
  });

  it("names a sort whose automation order could not be stored", async () => {
    vi.mocked(reorderAutomations).mockRejectedValueOnce(new Error("disk full"));
    const failure = vi.spyOn(toast, "failure");
    state().sortAutomationFolderByName(null);
    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Couldn't sort by name" })
      )
    );
  });

  it.each([
    [["b"], "Couldn't move “b”"],
    [["b", "c"], "Couldn't move 2 automations"],
  ])("names the automations %j that could not be moved", async (ids, title) => {
    vi.mocked(moveAutomationsToFolder).mockRejectedValueOnce(new Error("disk full"));
    const failure = vi.spyOn(toast, "failure");
    state().moveAutomationsToFolder(ids, "f1");
    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(expect.objectContaining({ title }))
    );
    expect(listAutomations).toHaveBeenCalled();
  });
});
