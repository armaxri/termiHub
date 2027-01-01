/**
 * A delete one test leaves inside its Undo window must not commit in the next
 * test (the test setup drops it). Its window is a real 10 s timer: on a slow
 * runner it ended inside a later test and deleted rows that test had just
 * seeded (multiSelectContract, Workspaces, after #10021).
 *
 * The two tests depend on running in order, which Vitest does within a file.
 */
import { describe, expect, it, vi } from "vitest";
import { deferDelete, flushPendingDeletes } from "@/utils/undoableDelete";

const commit = vi.fn(() => Promise.resolve());

describe("deferred deletes across tests", () => {
  it("leaves a delete inside its Undo window", () => {
    deferDelete(commit);
    expect(commit).not.toHaveBeenCalled();
  });

  it("never commits the delete the previous test left", async () => {
    await flushPendingDeletes();
    expect(commit).not.toHaveBeenCalled();
  });
});
