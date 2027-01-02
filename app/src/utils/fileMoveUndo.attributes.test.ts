/**
 * Undo for Change permissions and Change owner (#10181): the same Undo toast
 * and Cmd/Ctrl+Z as a move or rename put the old mode or owner back, and
 * refuse with a reason when the file is gone or was changed since.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import type { ToastAction } from "@/components/ui/Toast/toast";
import type { FileEntry } from "@/types/connection";
import type { FileOwner } from "@/types/generated/FileOwner";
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

/** Folder -> its entries; a missing folder fails to list (e.g. disconnected). */
const listings = new Map<string, FileEntry[]>();
const list = (dir: string) => {
  const found = listings.get(dir);
  return found ? Promise.resolve(found) : Promise.reject(new Error("not connected"));
};
function file(dir: string, name: string, permissions: string | null, owner?: FileOwner): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions,
    writable: null,
    owner,
  };
}
const owner = (uid: number, gid: number, user: string, group: string): FileOwner => ({
  uid,
  gid,
  user,
  group,
});

const localSetPermissions = vi.fn((_p: string, _m: number) => Promise.resolve());
const sessionSetPermissions = vi.fn((_s: string, _p: string, _m: number) => Promise.resolve());
const localSetOwner = vi.fn((_p: string, _u: unknown, _g: unknown) => Promise.resolve());
const sessionSetOwner = vi.fn((_s: string, _p: string, _u: unknown, _g: unknown) =>
  Promise.resolve()
);
vi.mock("@/services/api", () => ({
  localListDir: (dir: string) => list(dir),
  sessionListFiles: (_id: string, dir: string) => list(dir),
  localRename: vi.fn(),
  sessionRenameFile: vi.fn(),
  localSetPermissions: (p: string, m: number) => localSetPermissions(p, m),
  sessionSetPermissions: (s: string, p: string, m: number) => sessionSetPermissions(s, p, m),
  localSetOwner: (p: string, u: unknown, g: unknown) => localSetOwner(p, u, g),
  sessionSetOwner: (s: string, p: string, u: unknown, g: unknown) => sessionSetOwner(s, p, u, g),
}));

import {
  attributeUndoBlocker,
  canOfferAttributeUndo,
  fileMoveUndoTestId,
  offerAttributeUndo,
  resetFileUndo,
  undoLastFileOp,
  type UndoableAttributeOp,
} from "./fileMoveUndo";

const LOCAL = { kind: "local" } as const;
const SESSION = { kind: "session", sessionId: "s1" } as const;

function undoButton(): ToastAction {
  expect(info).toHaveBeenCalledTimes(1);
  const [, options] = info.mock.calls[0] as [string, { action: ToastAction; testId?: string }];
  expect(options.testId).toBe(fileMoveUndoTestId);
  expect(options.action.label).toBe("Undo");
  return options.action;
}

async function clickUndo(): Promise<void> {
  undoButton().onClick?.();
  await flushAsync();
}

function chmodOp(over: Partial<UndoableAttributeOp> = {}): UndoableAttributeOp {
  return {
    place: LOCAL,
    path: "/srv/deploy.sh",
    change: { kind: "permissions", before: 0o755, after: 0o644 },
    ...over,
  };
}

function chownOp(over: Partial<UndoableAttributeOp> = {}): UndoableAttributeOp {
  return {
    place: LOCAL,
    path: "/srv/deploy.sh",
    change: {
      kind: "owner",
      before: owner(1001, 20, "arne", "staff"),
      user: "root",
      group: 0,
    },
    ...over,
  };
}

describe("Change permissions / Change owner Undo (#10181)", () => {
  beforeEach(() => {
    info.mockClear();
    failure.mockClear();
    localSetPermissions.mockClear();
    sessionSetPermissions.mockClear();
    localSetOwner.mockClear();
    sessionSetOwner.mockClear();
    listings.clear();
    resetFileUndo();
  });

  it("says the new mode and puts the old mode back on Undo, then re-lists", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rw-r--r--")]);
    const onUndone = vi.fn();
    expect(offerAttributeUndo(chmodOp({ onUndone }), "deploy.sh")).toBe(true);
    expect(info.mock.calls[0][0]).toBe("Permissions of “deploy.sh” changed to rw-r--r--");
    await clickUndo();
    expect(localSetPermissions).toHaveBeenCalledWith("/srv/deploy.sh", 0o755);
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });

  it("restores special bits exactly", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x")]);
    offerAttributeUndo(
      chmodOp({ change: { kind: "permissions", before: 0o4755, after: 0o755 } }),
      "deploy.sh"
    );
    await clickUndo();
    expect(localSetPermissions).toHaveBeenCalledWith("/srv/deploy.sh", 0o4755);
  });

  it("restores a session file's mode through the session", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rw-r--r--")]);
    offerAttributeUndo(chmodOp({ place: SESSION }), "deploy.sh");
    await clickUndo();
    expect(sessionSetPermissions).toHaveBeenCalledWith("s1", "/srv/deploy.sh", 0o755);
    expect(localSetPermissions).not.toHaveBeenCalled();
  });

  it("says the new owner and puts the old ids back on Undo", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x", owner(0, 0, "root", "wheel"))]);
    offerAttributeUndo(chownOp(), "deploy.sh");
    expect(info.mock.calls[0][0]).toBe("Owner of “deploy.sh” changed to root / 0");
    await clickUndo();
    expect(localSetOwner).toHaveBeenCalledWith("/srv/deploy.sh", 1001, 20);
    expect(failure).not.toHaveBeenCalled();
  });

  it("restores only the side that changed", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x", owner(1001, 0, "arne", "wheel"))]);
    offerAttributeUndo(
      chownOp({
        place: SESSION,
        change: { kind: "owner", before: owner(1001, 20, "arne", "staff"), user: null, group: 0 },
      }),
      "deploy.sh"
    );
    expect(info.mock.calls[0][0]).toBe("Group of “deploy.sh” changed to 0");
    await clickUndo();
    expect(sessionSetOwner).toHaveBeenCalledWith("s1", "/srv/deploy.sh", null, 20);
  });

  it("refuses when the file is gone, and changes nothing", async () => {
    listings.set("/srv", []);
    offerAttributeUndo(chmodOp(), "deploy.sh");
    await clickUndo();
    expect(localSetPermissions).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the permissions change",
      reason: "“deploy.sh” is no longer in /srv",
    });
  });

  it("refuses when the mode was changed since", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwx------")]);
    offerAttributeUndo(chmodOp(), "deploy.sh");
    await clickUndo();
    expect(localSetPermissions).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the permissions change",
      reason: "The permissions of “deploy.sh” have changed since",
    });
  });

  it("refuses when the owner was changed since", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x", owner(5, 0, "bob", "wheel"))]);
    offerAttributeUndo(chownOp(), "deploy.sh");
    await clickUndo();
    expect(localSetOwner).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the owner change",
      reason: "The owner of “deploy.sh” has changed since",
    });
  });

  it("refuses while the folder can't be read (e.g. disconnected)", async () => {
    offerAttributeUndo(chmodOp({ place: SESSION }), "deploy.sh");
    await clickUndo();
    expect(sessionSetPermissions).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the permissions change",
      reason: "Couldn't read /srv to check “deploy.sh”: not connected",
    });
  });

  it("says why when putting it back fails", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x", owner(0, 0, "root", "wheel"))]);
    localSetOwner.mockImplementationOnce(() =>
      Promise.reject(new Error("Operation not permitted"))
    );
    offerAttributeUndo(chownOp(), "deploy.sh");
    await clickUndo();
    expect(failure).toHaveBeenCalledWith({
      title: "Couldn't undo the owner change",
      reason: "Operation not permitted",
    });
  });

  it("Cmd/Ctrl+Z undoes it once, on the same place only", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rw-r--r--")]);
    offerAttributeUndo(chmodOp(), "deploy.sh");
    expect(undoLastFileOp(SESSION)).toBe(false);
    expect(undoLastFileOp(LOCAL)).toBe(true);
    await flushAsync();
    expect(localSetPermissions).toHaveBeenCalledTimes(1);
    expect(undoLastFileOp(LOCAL)).toBe(false);
    undoButton().onClick?.();
    await flushAsync();
    expect(localSetPermissions).toHaveBeenCalledTimes(1);
  });

  it("is not offered when nothing changed, the old owner is unknown, or the path is raw", () => {
    expect(
      canOfferAttributeUndo(
        chmodOp({ change: { kind: "permissions", before: 0o644, after: 0o644 } })
      )
    ).toBe(false);
    expect(
      canOfferAttributeUndo(
        chownOp({
          change: {
            kind: "owner",
            before: { uid: null, gid: 20, user: null, group: "staff" },
            user: 0,
            group: null,
          },
        })
      )
    ).toBe(false);
    expect(
      canOfferAttributeUndo(
        chownOp({
          change: { kind: "owner", before: owner(1, 2, "a", "b"), user: null, group: null },
        })
      )
    ).toBe(false);
    expect(canOfferAttributeUndo(chmodOp({ path: RAW_FILE }))).toBe(false);
    expect(offerAttributeUndo(chmodOp({ path: RAW_FILE }), "x")).toBe(false);
    expect(info).not.toHaveBeenCalled();
  });

  it("the blocker accepts an owner set by name when the name matches", async () => {
    listings.set("/srv", [file("/srv", "deploy.sh", "rwxr-xr-x", owner(0, 0, "root", "wheel"))]);
    expect(await attributeUndoBlocker(chownOp())).toBeNull();
  });
});
