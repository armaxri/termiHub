/**
 * The folder copy walk's bounds and progress (#7723, #7807): the walk lists
 * up to {@link MAX_FOLDER_COPY_ENTRIES} entries, counted page by page, and a
 * large walk shows how far it got in one toast that updates in place.
 */
import type { ToastProgress } from "@/components/ui/Toast/toast";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const ui = vi.hoisted(() => ({
  toast: { failure: vi.fn(), progress: vi.fn((spec: ToastProgress) => spec.id), dismiss: vi.fn() },
}));
vi.mock("@/components/ui", () => ui);

import {
  FOLDER_WALK_PROGRESS_FROM,
  FOLDER_WALK_PROGRESS_STEP,
  FolderWalkGuard,
  MAX_FOLDER_COPY_DEPTH,
  MAX_FOLDER_COPY_ENTRIES,
} from "./folderWalkGuard";

function entries(count: number): FileEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `f${i}`,
    path: `/d/f${i}`,
    isDirectory: false,
    size: 1,
    modified: "",
  })) as FileEntry[];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FolderWalkGuard bounds", () => {
  it("lets a walk list far more than the old 100,000 entries", () => {
    expect(MAX_FOLDER_COPY_ENTRIES).toBe(1_000_000);
    const walk = new FolderWalkGuard();
    walk.count(120_000);
    walk.count(MAX_FOLDER_COPY_ENTRIES - 120_000);
    expect(walk.listedEntries).toBe(MAX_FOLDER_COPY_ENTRIES);
  });

  it("stops the walk one entry past the bound", () => {
    const walk = new FolderWalkGuard();
    walk.count(MAX_FOLDER_COPY_ENTRIES);
    expect(() => walk.count(1)).toThrow(/more than 1,000,000 items/);
  });

  it("still stops a walk nested too deep", () => {
    const walk = new FolderWalkGuard();
    expect(() => walk.enter("/d", MAX_FOLDER_COPY_DEPTH)).not.toThrow();
    expect(() => walk.enter("/d/loop", MAX_FOLDER_COPY_DEPTH + 1)).toThrow(
      /nested deeper than 32 folders/
    );
  });
});

describe("FolderWalkGuard.list", () => {
  it("counts each page as it arrives and stops the listing at the bound", async () => {
    const walk = new FolderWalkGuard();
    walk.count(MAX_FOLDER_COPY_ENTRIES - 10);
    let pagesAsked = 0;
    const endless = (onPage: (n: number) => void) => {
      for (;;) {
        pagesAsked++;
        onPage(5);
      }
    };
    await expect(walk.list(async (onPage) => endless(onPage))).rejects.toThrow(
      /more than 1,000,000 items/
    );
    expect(pagesAsked).toBe(3);
  });

  it("counts entries a listing returns without reporting pages", async () => {
    const walk = new FolderWalkGuard();
    const listed = await walk.list(async () => entries(7));
    expect(listed).toHaveLength(7);
    expect(walk.listedEntries).toBe(7);
  });

  it("does not count reported pages twice", async () => {
    const walk = new FolderWalkGuard();
    await walk.list(async (onPage) => {
      onPage(3);
      onPage(4);
      return entries(7);
    });
    expect(walk.listedEntries).toBe(7);
  });
});

describe("FolderWalkGuard progress", () => {
  it("stays quiet for a small walk", () => {
    const walk = new FolderWalkGuard();
    walk.count(FOLDER_WALK_PROGRESS_FROM - 1);
    walk.report();
    expect(ui.toast.progress).not.toHaveBeenCalled();
    expect(ui.toast.dismiss).not.toHaveBeenCalled();
  });

  it("shows one toast for a large walk, moves it on by steps, and closes it", () => {
    const walk = new FolderWalkGuard();
    walk.count(FOLDER_WALK_PROGRESS_FROM);
    walk.count(FOLDER_WALK_PROGRESS_STEP - 1);
    walk.count(1);
    expect(ui.toast.progress).toHaveBeenCalledTimes(2);
    const [[first], [second]] = ui.toast.progress.mock.calls;
    expect(first.title).toBe("Copying a large folder: 10,000 items found so far…");
    expect(second.title).toBe("Copying a large folder: 20,000 items found so far…");
    // One progress toast, updated in place: it offers Hide, and no Stop (#9518).
    expect(second.id).toBe(first.id);
    expect(first.onStop).toBeUndefined();

    walk.report();
    expect(ui.toast.dismiss).toHaveBeenCalledWith(first.id);
  });

  it("gives each walk its own toast", () => {
    const a = new FolderWalkGuard();
    const b = new FolderWalkGuard();
    a.count(FOLDER_WALK_PROGRESS_FROM);
    b.count(FOLDER_WALK_PROGRESS_FROM);
    const ids = ui.toast.progress.mock.calls.map(([spec]) => spec.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("closes the toast when the walk stops at the bound", () => {
    const walk = new FolderWalkGuard();
    walk.count(FOLDER_WALK_PROGRESS_FROM);
    expect(() => walk.count(MAX_FOLDER_COPY_ENTRIES)).toThrow();
    walk.report();
    expect(ui.toast.dismiss).toHaveBeenCalledTimes(1);
  });
});
