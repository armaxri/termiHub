/**
 * Duplicating saved connections (#6841): the copy lands right after its
 * original, bulk duplicates keep their order, a paste lands in the target
 * folder, secrets are left to the backend and a copy without its saved
 * password says so.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  persistDuplicate: vi.fn((c: { id: string }) => Promise.resolve({ id: c.id, secrets: "copied" })),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() => Promise.resolve({ version: "1", externalConnectionFiles: [] })),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

import { toast } from "@/components/ui";
import { persistDuplicate } from "@/services/storage";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import type { SavedConnection } from "@/types/connection";

import { useAppStore } from "../appStore";
import { currentConnectionsView } from "../connectionsBridge";
import { copyName } from "./connectionDuplicate";

setupConnectionsRegion();

function conn(id: string, folderId: string | null = null): SavedConnection {
  return {
    id,
    name: id,
    folderId,
    config: { type: "ssh", config: { host: "h", username: "u", savePassword: true } },
    lastUsedAt: 1_764_547_200_000,
    favorite: true,
  };
}

const ids = () => currentConnectionsView().connections.map((c) => c.id);
const names = () => currentConnectionsView().connections.map((c) => c.name);

describe("duplicating connections (#6841)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.mocked(persistDuplicate).mockClear();
  });

  it("shows the copy right after its original at once", () => {
    seedConnectionsRegion({ connections: [conn("web01"), conn("web02"), conn("web03")] });

    void useAppStore.getState().duplicateConnection("web01");

    expect(names()).toEqual(["web01", "Copy of web01", "web02", "web03"]);
  });

  it("keeps the copy after its original once the persist lands, and resolves its id", async () => {
    seedConnectionsRegion({ connections: [conn("web01"), conn("web02")] });

    const id = await useAppStore.getState().duplicateConnection("web01");

    expect(ids()).toEqual(["web01", id, "web02"]);
    expect(names()[1]).toBe("Copy of web01");
  });

  it("asks the backend to copy the original's secrets, never sending a password", async () => {
    const original = conn("web01");
    original.sourceFile = "/team.json";
    original.config.config.password = "should-not-leave";
    seedConnectionsRegion({ connections: [original] });

    await useAppStore.getState().duplicateConnection("web01");

    const [copy, originalId, originalSource] = vi.mocked(persistDuplicate).mock.calls[0];
    expect(originalId).toBe("web01");
    expect(originalSource).toBe("/team.json");
    expect(copy.config.config.password).toBeUndefined();
    expect(copy.lastUsedAt).toBeUndefined();
    expect(copy.favorite).toBeUndefined();
    expect(copy.id).not.toBe("web01");
  });

  it("duplicates a selection in order, each copy after its original", async () => {
    seedConnectionsRegion({ connections: [conn("a"), conn("b"), conn("c")] });

    const copies = await useAppStore.getState().duplicateConnections(["a", "c"]);

    expect(copies).toHaveLength(2);
    expect(names()).toEqual(["a", "Copy of a", "b", "c", "Copy of c"]);
  });

  it("pastes copies into another folder under their own names, at its end", async () => {
    seedConnectionsRegion({
      folders: [{ id: "Prod", name: "Prod", parentId: null, isExpanded: true }],
      connections: [conn("web01"), conn("Prod/db", "Prod")],
    });

    await useAppStore.getState().duplicateConnections(["web01"], { folderId: "Prod" });

    const view = currentConnectionsView().connections;
    expect(view.map((c) => c.name)).toEqual(["web01", "Prod/db", "web01"]);
    expect(view[2].folderId).toBe("Prod");
  });

  it("skips connections that are gone", async () => {
    seedConnectionsRegion({ connections: [conn("a")] });

    const copies = await useAppStore.getState().duplicateConnections(["gone"]);

    expect(copies).toEqual([]);
    expect(persistDuplicate).not.toHaveBeenCalled();
  });

  it("says when the saved password could not be copied, and offers Edit", async () => {
    vi.mocked(persistDuplicate).mockImplementationOnce((c) =>
      Promise.resolve({ id: c.id, secrets: "notCopied" })
    );
    const info = vi.spyOn(toast, "info");
    const edit = vi.spyOn(useAppStore.getState(), "openConnectionEditorTab");
    seedConnectionsRegion({ connections: [conn("web01")] });

    const id = await useAppStore.getState().duplicateConnection("web01");

    expect(info).toHaveBeenCalledWith(
      "Saved password not copied to “Copy of web01”",
      expect.objectContaining({ action: expect.objectContaining({ label: "Edit" }) })
    );
    const action = info.mock.calls[0][1]?.action;
    action?.onClick?.();
    expect(edit).toHaveBeenCalledWith(id);
    info.mockRestore();
  });

  it("drops a copy whose persist failed and reports it", async () => {
    vi.mocked(persistDuplicate).mockImplementationOnce(() => Promise.reject(new Error("disk")));
    const error = vi.spyOn(toast, "error");
    seedConnectionsRegion({ connections: [conn("web01")] });

    const id = await useAppStore.getState().duplicateConnection("web01");

    expect(id).toBeNull();
    expect(ids()).toEqual(["web01"]);
    expect(error).toHaveBeenCalledWith(
      "Couldn't duplicate “web01”",
      expect.objectContaining({ description: "disk" })
    );
    error.mockRestore();
  });
});

describe("copyName", () => {
  it("prefixes a copy next to its original and keeps the name elsewhere", () => {
    expect(copyName(conn("web01"), null)).toBe("Copy of web01");
    expect(copyName(conn("web01"), "Prod")).toBe("web01");
  });
});
