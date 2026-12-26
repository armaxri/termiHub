import { describe, expect, it, vi } from "vitest";
import type { FileEntry } from "@/types/generated/FileEntry";
import {
  newTransferGroup,
  planFolderCopy,
  planOfTree,
  SharedFolderListings,
  withPlannedTotals,
} from "./transferGroup";

function file(path: string, size: number): FileEntry {
  return { name: path.split("/").pop()!, path, isDirectory: false, size } as FileEntry;
}

function folder(path: string, extra: Partial<FileEntry> = {}): FileEntry {
  return { name: path.split("/").pop()!, path, isDirectory: true, size: 0, ...extra } as FileEntry;
}

const tree: Record<string, FileEntry[]> = {
  "/src": [file("/src/a.txt", 10), folder("/src/sub"), file("/src/b.txt", 20)],
  "/src/sub": [file("/src/sub/c.txt", 30), folder("/src/sub/empty")],
  "/src/sub/empty": [],
};

describe("folder copy plan (#9215)", () => {
  it("counts every file below the folder and their bytes", async () => {
    const plan = await planFolderCopy("/src", async (dir) => tree[dir] ?? []);
    expect(plan).toEqual({ files: 3, bytes: 60 });
  });

  it("never follows a linked folder, as the copy skips it", async () => {
    const list = vi.fn(async (dir: string) =>
      dir === "/src"
        ? [
            file("/src/a.txt", 10),
            folder("/src/home", { isSymlink: true, symlinkTarget: "/home/me" }),
          ]
        : [file(`${dir}/secret`, 999)]
    );
    expect(await planFolderCopy("/src", list)).toEqual({ files: 1, bytes: 10 });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("gives up without a plan when a listing fails", async () => {
    const plan = await planFolderCopy("/src", async (dir) => {
      if (dir === "/src/sub") throw new Error("permission denied");
      return tree[dir] ?? [];
    });
    expect(plan).toBeNull();
  });

  it("gives up once the copy ended", async () => {
    let ended = false;
    const plan = await planFolderCopy(
      "/src",
      async (dir) => {
        ended = true;
        return tree[dir] ?? [];
      },
      () => ended
    );
    expect(plan).toBeNull();
  });

  it("plans a tree already listed whole", () => {
    const plan = planOfTree([
      { entry: file("/src/a.txt", 10), children: [] },
      {
        entry: folder("/src/sub"),
        children: [{ entry: file("/src/sub/c.txt", 30), children: [] }],
      },
    ]);
    expect(plan).toEqual({ files: 2, bytes: 40 });
  });

  it("puts the plan on the copy's group", () => {
    const group = newTransferGroup("/srv/site");
    expect(withPlannedTotals(group, { files: 212, bytes: 5000 })).toEqual({
      ...group,
      totalFiles: 212,
      totalBytes: 5000,
    });
  });
});

describe("listings a folder copy shares with its plan (#9215)", () => {
  it("lists each folder once, whichever side asks first", async () => {
    const list = vi.fn(async (dir: string) => tree[dir] ?? []);
    const shared = new SharedFolderListings(list);
    expect(await shared.forPlan("/src")).toBe(await shared.forCopy("/src"));
    expect(await shared.forCopy("/src/sub")).toBe(await shared.forPlan("/src/sub"));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("lets the copy's walk guard follow the plan's listing page by page", async () => {
    let release: (entries: FileEntry[]) => void = () => undefined;
    const shared = new SharedFolderListings((_dir, onPage) => {
      onPage?.(3);
      return new Promise<FileEntry[]>((resolve) => {
        release = (entries) => {
          onPage?.(2);
          resolve(entries);
        };
      });
    });
    void shared.forPlan("/src");
    const pages: number[] = [];
    const copied = shared.forCopy("/src", (n) => pages.push(n));
    release([]);
    await copied;
    expect(pages).toEqual([3, 2]);
  });

  it("stops the listing with the copy's own error when its walk guard does", async () => {
    const shared = new SharedFolderListings(async (_dir, onPage) => {
      await Promise.resolve();
      onPage?.(5);
      return [];
    });
    const planned = shared.forPlan("/src");
    const bound = new Error("more than 1,000,000 items");
    const copied = shared.forCopy("/src", () => {
      throw bound;
    });
    await expect(copied).rejects.toBe(bound);
    await expect(planned).rejects.toBe(bound);
  });

  it("fails the copy with the error of the plan's listing, without listing again", async () => {
    const denied = new Error("permission denied");
    const list = vi.fn(async () => {
      throw denied;
    });
    const shared = new SharedFolderListings(list);
    await expect(shared.forPlan("/src")).rejects.toBe(denied);
    await expect(shared.forCopy("/src")).rejects.toBe(denied);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
