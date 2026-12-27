import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      loading: vi.fn(() => "toast-id"),
      info: vi.fn(() => "info-id"),
      failure: vi.fn((_: ToastFailure) => "failure-id"),
      dismiss: vi.fn(),
    },
  };
});

import { toast } from "@/components/ui";
import {
  deleteServiceWithUndo,
  undoServiceDelete,
  UNDO_RESTARTS_RUNNING,
  type ServiceDelete,
} from "./serviceDeleteUndo";

function service(overrides: Partial<ServiceDelete> = {}): ServiceDelete {
  return {
    name: "db",
    label: "“db”",
    testId: "svc-undo",
    wasRunning: true,
    remove: vi.fn(() => Promise.resolve()),
    restore: vi.fn(() => Promise.resolve()),
    start: vi.fn(() => Promise.resolve()),
    failed: vi.fn(),
    ...overrides,
  };
}

/** The action of the `n`-th info toast. */
function infoAction(n = 0): { label: string; onClick: () => void } {
  return (
    vi.mocked(toast.info).mock.calls[n][1] as { action: { label: string; onClick: () => void } }
  ).action;
}

describe("service delete and its Undo (#9553)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("restarts what was running, by default", async () => {
    expect(UNDO_RESTARTS_RUNNING).toBe(true);
    const svc = service();
    await deleteServiceWithUndo(svc);
    expect(toast.loading).toHaveBeenCalledWith("Deleting db…");
    expect(toast.info).toHaveBeenCalledWith(
      "Deleted db",
      expect.objectContaining({ id: "toast-id", testId: "svc-undo" })
    );
    infoAction().onClick();
    await vi.waitFor(() => expect(svc.start).toHaveBeenCalledTimes(1));
    expect(svc.restore).toHaveBeenCalledTimes(1);
    expect(vi.mocked(svc.restore).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(svc.start).mock.invocationCallOrder[0]
    );
  });

  it("does not start what was stopped", async () => {
    const svc = service({ wasRunning: false });
    await undoServiceDelete(svc);
    expect(svc.restore).toHaveBeenCalledTimes(1);
    expect(svc.start).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("the other choice: says it is back stopped and offers Start", async () => {
    const svc = service();
    await undoServiceDelete(svc, false);
    expect(svc.start).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Restored db, stopped", expect.anything());
    const start = infoAction();
    expect(start.label).toBe("Start");
    start.onClick();
    expect(svc.start).toHaveBeenCalledTimes(1);
  });

  it("does not start what could not be restored, and offers to try again", async () => {
    const svc = service({ restore: vi.fn(() => Promise.reject(new Error("too late"))) });
    await undoServiceDelete(svc);
    expect(svc.start).not.toHaveBeenCalled();
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't restore “db”" })
    );
  });

  it("tells a failed delete and offers no Undo", async () => {
    const err = new Error("no");
    const svc = service({ remove: vi.fn(() => Promise.reject(err)) });
    await expect(deleteServiceWithUndo(svc)).rejects.toBe(err);
    expect(svc.failed).toHaveBeenCalledWith(err, "toast-id");
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("only dismisses the loading toast when Undo is not offered", async () => {
    await deleteServiceWithUndo(service({ undoable: false }));
    expect(toast.dismiss).toHaveBeenCalledWith("toast-id");
    expect(toast.info).not.toHaveBeenCalled();
  });
});
