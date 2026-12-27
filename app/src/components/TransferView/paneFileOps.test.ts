/** The transfer-view panes' file operations (#6643). */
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
  localSetPermissions: vi.fn(),
  localSetOwner: vi.fn(),
  localCreateSymlink: vi.fn(),
  localMoveToTrash: vi.fn(),
  vscodeOpenLocal: vi.fn(),
  sessionSetPermissions: vi.fn(),
  sessionSetOwner: vi.fn(),
  sessionCreateSymlink: vi.fn(),
  sessionVscodeOpenRemote: vi.fn(),
}));
vi.mock("@/services/api", () => api);

import { paneFileOps } from "./paneFileOps";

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

  it("changes attributes and opens VS Code on the local disk (#9610)", async () => {
    const ops = paneFileOps("local", null);
    await ops.setPermissions?.("/x/a", 0o755);
    await ops.setOwner?.("/x/a", "alice", 20);
    await ops.createSymlink?.("/x/a", "/x/link");
    await ops.openInVscode?.("/x/a");
    expect(api.localSetPermissions).toHaveBeenCalledWith("/x/a", 0o755);
    expect(api.localSetOwner).toHaveBeenCalledWith("/x/a", "alice", 20);
    expect(api.localCreateSymlink).toHaveBeenCalledWith("/x/a", "/x/link");
    expect(api.vscodeOpenLocal).toHaveBeenCalledWith("/x/a");
  });

  it("changes attributes and opens VS Code through the session (#9610)", async () => {
    const ops = paneFileOps("remote", "s1");
    await ops.setPermissions?.("/x/a", 0o700);
    await ops.setOwner?.("/x/a", 1000, null);
    await ops.createSymlink?.("/x/a", "/x/link");
    await ops.openInVscode?.("/x/a");
    expect(api.sessionSetPermissions).toHaveBeenCalledWith("s1", "/x/a", 0o700);
    expect(api.sessionSetOwner).toHaveBeenCalledWith("s1", "/x/a", 1000, null);
    expect(api.sessionCreateSymlink).toHaveBeenCalledWith("s1", "/x/a", "/x/link");
    expect(api.sessionVscodeOpenRemote).toHaveBeenCalledWith("s1", "/x/a");
  });

  it("refuses a user name on a session, which takes numeric ids only (#8318)", () => {
    const ops = paneFileOps("remote", "s1");
    expect(() => ops.setOwner?.("/x/a", "alice", null)).toThrow("type the numeric ID");
    expect(api.sessionSetOwner).not.toHaveBeenCalled();
  });

  it("offers no attribute or VS Code ops without a remote session", () => {
    const ops = paneFileOps("remote", null);
    expect(ops.setPermissions).toBeUndefined();
    expect(ops.openInVscode).toBeUndefined();
  });
});
