/** "Edit N connections…" (#7231): saves through updateConnection, one Undo for all. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SavedConnection } from "@/types/connection";

const view = vi.hoisted(() => ({ connections: [] as SavedConnection[] }));
const store = vi.hoisted(() => ({
  updateConnection: vi.fn((c: { id: string }) => Promise.resolve<string | null>(c.id)),
}));
const toasts = vi.hoisted(() => ({
  undo: vi.fn<(message: string, opts: { onUndo: () => void; testId?: string }) => string>(
    () => "t"
  ),
  info: vi.fn(),
}));
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: view.connections, folders: [] }),
}));
vi.mock("@/store/appStore", () => ({ useAppStore: { getState: () => store } }));
vi.mock("@/services/savedConnectionTrust", () => ({
  confirmOnceSaved: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/utils/undoableDelete", () => ({ showUndoToast: toasts.undo }));
vi.mock("@/components/ui", () => ({ toast: { info: toasts.info, failure: vi.fn() } }));

import { applyBulkConnectionEdit } from "./connectionBulkEdit";
import { confirmOnceSaved } from "@/services/savedConnectionTrust";

function ssh(id: string, username: string, iconColor?: string): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: id, username } },
    ...(iconColor ? { iconColor } : {}),
  };
}

const serial: SavedConnection = {
  id: "COM3",
  name: "COM3",
  folderId: null,
  config: { type: "serial", config: { port: "COM3" } },
};

/** The connections as saved, by id: what the store now holds. */
function savedById(): Map<string, SavedConnection> {
  return new Map(
    store.updateConnection.mock.calls.map(([c]) => [c.id, c as unknown as SavedConnection])
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  view.connections = [ssh("a", "root", "red"), ssh("b", "deploy"), serial];
});

describe("applyBulkConnectionEdit", () => {
  it("saves each changed connection through updateConnection, only the changed field", async () => {
    const result = await applyBulkConnectionEdit(["a", "b"], { username: "ops" });
    expect(result.failed).toBe(0);
    const saved = savedById();
    expect(saved.get("a")).toEqual({ ...ssh("a", "ops"), iconColor: "red" });
    expect(saved.get("b")).toEqual(ssh("b", "ops"));
    // The new settings are the user's own, as after an editor save.
    expect(confirmOnceSaved).toHaveBeenCalledTimes(2);
    expect(toasts.undo).toHaveBeenCalledWith(
      "Changed 2 connections",
      expect.objectContaining({ testId: "bulk-edit-undo-toast" })
    );
  });

  it("names the skipped connections in the result", async () => {
    await applyBulkConnectionEdit(["a", "COM3"], { username: "ops", iconColor: "blue" });
    expect(savedById().get("COM3")).toEqual({ ...serial, iconColor: "blue" });
    expect(toasts.undo.mock.calls[0][0]).toBe(
      "Changed 2 connections. Skipped: “COM3” has no username or jump host."
    );
  });

  it("undoes the whole change in one step", async () => {
    await applyBulkConnectionEdit(["a", "b"], { username: "ops", iconColor: "green" });
    view.connections = [...savedById().values()];
    store.updateConnection.mockClear();
    toasts.undo.mock.calls[0][1].onUndo();
    await vi.waitFor(() => expect(store.updateConnection).toHaveBeenCalledTimes(2));
    const restored = savedById();
    expect(restored.get("a")).toEqual(ssh("a", "root", "red"));
    expect(restored.get("b")).toEqual(ssh("b", "deploy"));
  });

  it("offers Undo only for the connections that saved", async () => {
    store.updateConnection.mockImplementation((c) => Promise.resolve(c.id === "b" ? null : c.id));
    const result = await applyBulkConnectionEdit(["a", "b"], { username: "ops" });
    expect(result.failed).toBe(1);
    expect(result.saved.map((u) => u.before.id)).toEqual(["a"]);
    expect(toasts.undo.mock.calls[0][0]).toBe("Changed 1 connection");
    store.updateConnection.mockImplementation((c) => Promise.resolve(c.id));
  });

  it("says when nothing changed", async () => {
    await applyBulkConnectionEdit(["COM3"], { username: "ops" });
    expect(store.updateConnection).not.toHaveBeenCalled();
    expect(toasts.undo).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledWith(
      "Nothing changed. Skipped: “COM3” has no username or jump host.",
      { testId: "bulk-edit-noop-toast" }
    );
    toasts.info.mockClear();
    await applyBulkConnectionEdit(["a"], { username: "root" });
    expect(toasts.info).toHaveBeenCalledWith(
      "Nothing changed: the connections already had these values",
      { testId: "bulk-edit-noop-toast" }
    );
  });
});
