/** The transfer-view panes' file operations and name checks (#6643). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const api = vi.hoisted(() => ({
  localDelete: vi.fn(),
  localListDir: vi.fn(),
  localMkdir: vi.fn(),
  localRename: vi.fn(),
  sessionDeleteFile: vi.fn(),
  sessionListFiles: vi.fn(),
  sessionMkdir: vi.fn(),
  sessionRenameFile: vi.fn(),
}));
vi.mock("@/services/api", () => api);

import { entryNameError, paneFileOps } from "./paneFileOps";

const dir = { name: "d", path: "/x/d", isDirectory: true } as FileEntry;

beforeEach(() => vi.clearAllMocks());

describe("paneFileOps", () => {
  it("runs the local pane on the local disk, never clobbering on rename", async () => {
    const ops = paneFileOps("local", null);
    await ops.list("/x");
    await ops.mkdir("/x/new");
    await ops.rename("/x/a", "/x/b");
    await ops.remove(dir);
    expect(api.localListDir).toHaveBeenCalledWith("/x");
    expect(api.localMkdir).toHaveBeenCalledWith("/x/new");
    expect(api.localRename).toHaveBeenCalledWith("/x/a", "/x/b", { overwrite: false });
    expect(api.localDelete).toHaveBeenCalledWith("/x/d", true);
  });

  it("runs the remote pane through its session", async () => {
    const ops = paneFileOps("remote", "s1");
    await ops.list("/x");
    await ops.mkdir("/x/new");
    await ops.rename("/x/a", "/x/b");
    await ops.remove(dir);
    expect(api.sessionListFiles).toHaveBeenCalledWith("s1", "/x");
    expect(api.sessionMkdir).toHaveBeenCalledWith("s1", "/x/new");
    expect(api.sessionRenameFile).toHaveBeenCalledWith("s1", "/x/a", "/x/b");
    expect(api.sessionDeleteFile).toHaveBeenCalledWith("s1", "/x/d");
  });

  it("refuses without a remote session", async () => {
    await expect(paneFileOps("remote", null).list("/x")).rejects.toThrow("No remote connection");
    expect(api.sessionListFiles).not.toHaveBeenCalled();
  });
});

describe("entryNameError", () => {
  const existing = ["a.txt", "docs"];

  it("accepts a fresh name and the entry's own name", () => {
    expect(entryNameError("b.txt", existing)).toBeNull();
    expect(entryNameError("a.txt", existing, "a.txt")).toBeNull();
  });

  it("rejects empty, dot, separator and clashing names", () => {
    expect(entryNameError("  ", existing)).toBe("Enter a name.");
    expect(entryNameError("..", existing)).toMatch(/not a valid name/);
    expect(entryNameError("a/b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("a\\b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("docs", existing, "a.txt")).toMatch(/already exists/);
  });
});
