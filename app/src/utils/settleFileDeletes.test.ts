import { describe, expect, it, vi } from "vitest";
import { partialFailureCopy, settleEach } from "./settleFileDeletes";
import { moveToTrashLabel, trashName } from "./fileTrash";

describe("settleEach (#1394, #8802)", () => {
  it("runs every item even after a failure and says which ones failed", async () => {
    const error = new Error("denied");
    const run = vi.fn((n: string) => (n === "b" ? Promise.reject(error) : Promise.resolve()));
    const settled = await settleEach(["a", "b", "c"], run);
    expect(run).toHaveBeenCalledTimes(3);
    expect(settled.done).toEqual(["a", "c"]);
    expect(settled.failed).toEqual([{ entry: "b", error }]);
  });
});

describe("partialFailureCopy", () => {
  it("words a permanent delete like the sidebar always has", () => {
    expect(partialFailureCopy("delete", ["a", "b"], 3)).toEqual({
      title: "Couldn't delete 2 items",
      reason: "a, b (3 items deleted)",
    });
    expect(partialFailureCopy("delete", ["a"], 1)).toEqual({
      title: "Couldn't delete 1 item",
      reason: "a (1 item deleted)",
    });
  });

  it("words a move to the Trash", () => {
    expect(partialFailureCopy("trash", ["a"], 2)).toEqual({
      title: "Couldn't move 1 item to the Trash",
      reason: "a (2 items moved)",
    });
  });
});

describe("trashName", () => {
  it("is the Recycle Bin on Windows and the Trash elsewhere", () => {
    expect(trashName("windows")).toBe("Recycle Bin");
    expect(trashName("macos")).toBe("Trash");
    expect(trashName("linux")).toBe("Trash");
    expect(moveToTrashLabel("windows")).toBe("Move to Recycle Bin");
    expect(moveToTrashLabel("macos")).toBe("Move to Trash");
  });
});
