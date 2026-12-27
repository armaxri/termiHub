/**
 * Undo for a move or rename in the file browsers (#9600): the toast's Undo
 * and Cmd/Ctrl+Z put the items back with the same calls, and refuse with a
 * reason when the item moved on or its old place is taken.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import type { FileEntry } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { RAW_FILE } from "@/test/rawAddressFixture";

const info = vi.fn();
const failure = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      info: (...args: unknown[]) => info(...args),
      failure: (f: ToastFailure) => failure(f),
    },
  };
});

const listings = new Map<string, string[]>();
const list = (dir: string) => {
  const names = listings.get(dir);
  if (!names) return Promise.reject(new Error("no such folder"));
  return Promise.resolve(
    names.map(
      (name): FileEntry => ({
        name,
        path: `${dir}/${name}`,
        isDirectory: false,
        size: 1,
        modified: "",
        permissions: null,
        writable: null,
      })
    )
  );
};
const localRename = vi.fn<(from: string, to: string, o?: unknown) => Promise<void>>(() =>
  Promise.resolve()
);
const sessionRename = vi.fn<(id: string, from: string, to: string) => Promise<void>>(() =>
  Promise.resolve()
);
vi.mock("@/services/api", () => ({
  localListDir: (dir: string) => list(dir),
  sessionListFiles: (_id: string, dir: string) => list(dir),
  localRename: (from: string, to: string, o?: unknown) => localRename(from, to, o),
  sessionRenameFile: (id: string, from: string, to: string) => sessionRename(id, from, to),
}));

let ignoreCase = false;
vi.mock("@/utils/fileDragMove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/fileDragMove")>();
  return { ...actual, localNamesIgnoreCase: () => ignoreCase };
});

import {
  FILE_MOVE_UNDO_TEST_ID,
  canOfferFileUndo,
  fileUndoPlace,
  offerFileUndo,
  renamedMessage,
  resetFileUndo,
  undoLastFileOp,
  type UndoableFileOp,
} from "./fileMoveUndo";

const LOCAL = { kind: "local" } as const;

/** The Undo button of the only info toast raised. */
function undoButton(): ToastAction {
  expect(info).toHaveBeenCalledTimes(1);
  const [, options] = info.mock.calls[0] as [string, { action: ToastAction; testId?: string }];
  expect(options.testId).toBe(FILE_MOVE_UNDO_TEST_ID);
  expect(options.action.label).toBe("Undo");
  return options.action;
}

async function clickUndo(): Promise<void> {
  undoButton().onClick?.();
  await flushAsync();
}

describe("file move / rename Undo (#9600)", () => {
  beforeEach(() => {
    info.mockClear();
    failure.mockClear();
    localRename.mockClear();
    sessionRename.mockClear();
    listings.clear();
    ignoreCase = false;
    resetFileUndo();
  });

  it("undoes a rename by renaming back, then re-lists", async () => {
    listings.set("/home/u", ["new.txt"]);
    const onUndone = vi.fn();
    const step = { from: "/home/u/old.txt", to: "/home/u/new.txt" };
    offerFileUndo({ kind: "rename", place: LOCAL, steps: [step], onUndone }, renamedMessage(step));
    expect(info.mock.calls[0][0]).toBe("Renamed “old.txt” to “new.txt”");
    await clickUndo();
    expect(localRename).toHaveBeenCalledWith("/home/u/new.txt", "/home/u/old.txt", {
      overwrite: false,
    });
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });

  it("undoes a drag-move of several items in a session by moving each back", async () => {
    listings.set("/srv/site/old", ["a.txt", "b"]);
    listings.set("/srv/site", ["old"]);
    const op: UndoableFileOp = {
      kind: "move",
      place: { kind: "session", sessionId: "s1" },
      steps: [
        { from: "/srv/site/a.txt", to: "/srv/site/old/a.txt" },
        { from: "/srv/site/b", to: "/srv/site/old/b" },
      ],
    };
    offerFileUndo(op, "Moved 2 items to /srv/site/old");
    await clickUndo();
    expect(sessionRename).toHaveBeenCalledWith("s1", "/srv/site/old/a.txt", "/srv/site/a.txt");
    expect(sessionRename).toHaveBeenCalledWith("s1", "/srv/site/old/b", "/srv/site/b");
    expect(failure).not.toHaveBeenCalled();
  });

  it("refuses when the old place is taken, and moves nothing", async () => {
    listings.set("/d", ["a.txt"]);
    listings.set("/s", ["a.txt"]);
    offerFileUndo(
      { kind: "move", place: LOCAL, steps: [{ from: "/s/a.txt", to: "/d/a.txt" }] },
      "Moved “a.txt” to /d"
    );
    await clickUndo();
    expect(localRename).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the move",
      reason: "/s already has an item named “a.txt”",
    });
  });

  it("refuses when the item is no longer where the move put it", async () => {
    listings.set("/d", []);
    listings.set("/s", []);
    offerFileUndo(
      { kind: "rename", place: LOCAL, steps: [{ from: "/d/x", to: "/d/y" }] },
      "Renamed “x” to “y”"
    );
    await clickUndo();
    expect(localRename).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the rename",
      reason: "“y” is no longer in /d",
    });
  });

  it("puts back a rename that only changed the case on a folder that ignores case", async () => {
    ignoreCase = true;
    listings.set("/d", ["README.md"]);
    offerFileUndo(
      { kind: "rename", place: LOCAL, steps: [{ from: "/d/readme.md", to: "/d/README.md" }] },
      "Renamed"
    );
    await clickUndo();
    expect(localRename).toHaveBeenCalledWith("/d/README.md", "/d/readme.md", {
      overwrite: false,
    });
  });

  it("reports a rename back that fails", async () => {
    listings.set("/d", ["y"]);
    localRename.mockRejectedValueOnce(new Error("permission denied"));
    offerFileUndo({ kind: "rename", place: LOCAL, steps: [{ from: "/d/x", to: "/d/y" }] }, "R");
    await clickUndo();
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure.mock.calls[0][0].title).toBe("Couldn't undo the rename");
  });

  it("Cmd/Ctrl+Z undoes the last operation once, only on its own place", async () => {
    listings.set("/d", ["y"]);
    offerFileUndo({ kind: "rename", place: LOCAL, steps: [{ from: "/d/x", to: "/d/y" }] }, "R");
    expect(undoLastFileOp({ kind: "session", sessionId: "s1" })).toBe(false);
    expect(undoLastFileOp(LOCAL)).toBe(true);
    await flushAsync();
    expect(localRename).toHaveBeenCalledTimes(1);
    // One level: undone once, by the key or the button.
    expect(undoLastFileOp(LOCAL)).toBe(false);
    undoButton().onClick?.();
    await flushAsync();
    expect(localRename).toHaveBeenCalledTimes(1);
  });

  it("offers nothing without a step or for a name addressed by its bytes", () => {
    expect(canOfferFileUndo([])).toBe(false);
    expect(canOfferFileUndo([{ from: "/a", to: "/a" }])).toBe(false);
    expect(canOfferFileUndo([{ from: RAW_FILE, to: "/tmp/notes.txt" }])).toBe(false);
    expect(canOfferFileUndo([{ from: "/a", to: "/b" }])).toBe(true);
    expect(offerFileUndo({ kind: "move", place: LOCAL, steps: [] }, "Moved")).toBe(false);
    expect(info).not.toHaveBeenCalled();
    expect(undoLastFileOp(LOCAL)).toBe(false);
  });

  it("maps a pane's mode to its place", () => {
    expect(fileUndoPlace("local", null)).toEqual(LOCAL);
    expect(fileUndoPlace("session", "s1")).toEqual({ kind: "session", sessionId: "s1" });
    expect(fileUndoPlace("session", null)).toBeNull();
    expect(fileUndoPlace("none", "s1")).toBeNull();
  });
});
