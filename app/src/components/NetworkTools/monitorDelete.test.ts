/**
 * #6831: deleting a monitor hides it at once, names it and its recorded
 * checks in an Undo toast, and removes it (with its history) only once the
 * Undo window ends. Undo keeps the monitor and its history.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/components/ui", () => ({
  toast: {
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    failure: (f: ToastFailure) => failureTo(toast.error, f),
  },
}));

import { networkHttpMonitorRemove } from "@/services/networkApi";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import { toast } from "@/components/ui";
import type { HttpCheckResult, HttpMonitorState } from "@/types/network";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { useMonitorDownAlerts } from "./monitorDownAlerts";
import {
  deleteMonitorWithUndo,
  deletedMonitorMessage,
  useDeletedMonitors,
  withoutDeleted,
} from "./monitorDelete";

const SHOP = {
  config: { id: "shop", url: "https://shop.example/health", name: "Shop front page" },
  running: true,
  paused: false,
} as unknown as HttpMonitorState;

const checks = (n: number) => Array.from({ length: n }, () => ({}) as HttpCheckResult);

/** The Undo toast's message and its Undo action. */
function undoToast() {
  const [message, opts] = vi.mocked(toast.info).mock.calls[0];
  return { message, undo: () => opts?.action?.onClick() };
}

describe("deleteMonitorWithUndo (#6831)", () => {
  beforeEach(async () => {
    await flushPendingDeletes();
    vi.clearAllMocks();
    useDeletedMonitors.setState({ ids: [] });
    useMonitorDownAlerts.setState({ downIds: [] });
  });

  it("hides the monitor and names it and its checks, removing it only after the window", async () => {
    vi.mocked(listHttpMonitorChecks).mockResolvedValueOnce(checks(1204));
    useMonitorDownAlerts.getState().markDown("shop");
    await deleteMonitorWithUndo(SHOP);

    expect(withoutDeleted([SHOP], useDeletedMonitors.getState().ids)).toEqual([]);
    expect(undoToast().message).toBe(
      "Deleted monitor “Shop front page” and its 1,204 recorded checks."
    );
    expect(useMonitorDownAlerts.getState().downIds).toEqual([]);
    expect(networkHttpMonitorRemove).not.toHaveBeenCalled();

    await act(() => flushPendingDeletes());
    expect(networkHttpMonitorRemove).toHaveBeenCalledWith("shop");
  });

  it("Undo keeps the monitor and its history", async () => {
    await deleteMonitorWithUndo(SHOP);
    act(() => undoToast().undo());
    expect(useDeletedMonitors.getState().ids).toEqual([]);

    await act(() => flushPendingDeletes());
    expect(networkHttpMonitorRemove).not.toHaveBeenCalled();
  });

  it("shows the monitor again when the delete fails", async () => {
    vi.mocked(networkHttpMonitorRemove).mockRejectedValueOnce(new Error("busy"));
    await deleteMonitorWithUndo(SHOP);
    await act(() => flushPendingDeletes());
    await act(async () => {
      await Promise.resolve();
    });
    expect(useDeletedMonitors.getState().ids).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith("Couldn't delete monitor “Shop front page” — busy");
  });

  it("words the message by the number of checks", () => {
    expect(deletedMonitorMessage("Shop", null)).toBe("Deleted monitor “Shop”.");
    expect(deletedMonitorMessage("Shop", 0)).toBe("Deleted monitor “Shop”.");
    expect(deletedMonitorMessage("Shop", 1)).toBe(
      "Deleted monitor “Shop” and its 1 recorded check."
    );
  });
});
