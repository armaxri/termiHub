/**
 * Change permissions and Change owner offer Undo (#10181): after Apply, the
 * shared undo toast replaces the plain success toast, and its Undo (or
 * Cmd/Ctrl+Z) sets the old mode or ids back. The sidebar File browser and the
 * transfer panes share this hook, so one test covers both.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { ToastAction } from "@/components/ui/Toast/toast";
import type { FileEntry } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { inlineStatusLive } from "@/test/inlineStatusProbe";

const info = vi.fn();
const success = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      info: (...a: unknown[]) => info(...a),
      success: (...a: unknown[]) => success(...a),
    },
  };
});
vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

/** What the folder lists now; updated by the set calls below. */
let current: FileEntry;
const localSetPermissions = vi.fn((_p: string, mode: number) => {
  current = { ...current, permissions: mode === 0o755 ? "rwxr-xr-x" : "rw-r--r--" };
  return Promise.resolve();
});
const sessionSetOwner = vi.fn((_s: string, _p: string, uid: number | null, gid: number | null) => {
  current = { ...current, owner: { uid, gid, user: null, group: null } };
  return Promise.resolve();
});
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  localListDir: () => Promise.resolve([current]),
  sessionListFiles: () => Promise.resolve([current]),
  localSetPermissions: (p: string, m: number) => localSetPermissions(p, m),
  sessionSetOwner: (s: string, p: string, u: number | null, g: number | null) =>
    sessionSetOwner(s, p, u, g),
}));

import {
  useFileAttributeDialogs,
  type FileAttributeDialogs,
  type FileAttributeOpsRunner,
} from "./useFileAttributeDialogs";
import { resetFileUndo, undoLastFileOp, type FileUndoPlace } from "@/utils/fileMoveUndo";

const script: FileEntry = {
  name: "deploy.sh",
  path: "/srv/deploy.sh",
  isDirectory: false,
  size: 10,
  modified: "",
  permissions: "rwxr-xr-x",
  writable: true,
  owner: { uid: 1001, gid: 20, user: "arne", group: "staff" },
};

let container: HTMLDivElement;
let root: Root;

async function mount(
  place: FileUndoPlace | null,
  over: Partial<FileAttributeOpsRunner> = {}
): Promise<{ dialogs: FileAttributeDialogs; onUndone: () => void }> {
  let dialogs: FileAttributeDialogs | undefined;
  const onUndone = vi.fn();
  const ops: FileAttributeOpsRunner = {
    setPermissions: (p, m) => localSetPermissions(p, m),
    setOwner: (p, u, g) => sessionSetOwner("s1", p, u as number | null, g as number | null),
    createSymlink: () => Promise.resolve(),
    acceptsNames: false,
    onFailure: vi.fn(),
    undoPlace: place,
    onUndone,
    ...over,
  };
  function Harness() {
    dialogs = useFileAttributeDialogs(ops);
    return <>{dialogs.dialogs}</>;
  }
  await act(async () => root.render(<Harness />));
  return { dialogs: dialogs!, onUndone };
}

const inBody = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

async function click(id: string) {
  await act(async () => inBody(id).click());
  await flushAsync();
}

async function type(id: string, value: string) {
  const input = inBody(id) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function undoAction(): ToastAction {
  expect(info).toHaveBeenCalledTimes(1);
  return (info.mock.calls[0][1] as { action: ToastAction }).action;
}

describe("Change permissions / Change owner Undo toast (#10181)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    current = script;
    info.mockClear();
    success.mockClear();
    localSetPermissions.mockClear();
    sessionSetOwner.mockClear();
    resetFileUndo();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("a permissions change offers Undo, which sets the old mode back", async () => {
    const { dialogs, onUndone } = await mount({ kind: "local" });
    await act(async () => dialogs.open("permissions", script));
    await type("permissions-octal", "644");
    await click("permissions-apply");
    expect(localSetPermissions).toHaveBeenCalledWith("/srv/deploy.sh", 0o644);
    expect(success).not.toHaveBeenCalled();
    expect(info.mock.calls[0][0]).toBe("Permissions of “deploy.sh” changed to rw-r--r--");
    await act(async () => undoAction().onClick?.());
    await flushAsync();
    expect(localSetPermissions).toHaveBeenLastCalledWith("/srv/deploy.sh", 0o755);
    expect(onUndone).toHaveBeenCalledTimes(1);
  });

  it("an owner change on a session offers Undo, and Cmd/Ctrl+Z sets the old ids back", async () => {
    const place: FileUndoPlace = { kind: "session", sessionId: "s1" };
    const { dialogs } = await mount(place);
    await act(async () => dialogs.open("owner", script));
    await type("owner-uid", "0");
    await click("owner-apply");
    expect(sessionSetOwner).toHaveBeenCalledWith("s1", "/srv/deploy.sh", 0, null);
    expect(info.mock.calls[0][0]).toBe("Owner of “deploy.sh” changed to 0");
    expect(undoLastFileOp(place)).toBe(true);
    await flushAsync();
    expect(sessionSetOwner).toHaveBeenLastCalledWith("s1", "/srv/deploy.sh", 1001, null);
  });

  it("keeps the plain success toast when there is no place to undo on", async () => {
    const { dialogs } = await mount(null);
    await act(async () => dialogs.open("permissions", script));
    await type("permissions-octal", "644");
    await click("permissions-apply");
    expect(info).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith("Permissions updated for “deploy.sh”");
  });

  it("keeps the plain success toast when the old owner is not known", async () => {
    const { dialogs } = await mount({ kind: "local" });
    const unknownOwner = { ...script, owner: undefined };
    await act(async () => dialogs.open("owner", unknownOwner));
    await type("owner-uid", "0");
    await click("owner-apply");
    expect(info).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith("Owner updated for “deploy.sh”");
  });
});

/**
 * #10209: a dialog's status line takes a success toast raised while it is
 * open (#5830) and goes with the dialog. The outcome of an Apply is raised
 * once the dialog has closed, so it reaches the toast stack: exactly one
 * toast, Undo or plain.
 */
describe("Change permissions / Change owner outcome after the dialog closes (#10209)", () => {
  /** Each toast raised, with whether a dialog status line was live then. */
  let raised: { kind: string; message: string; inline: boolean }[];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    current = script;
    raised = [];
    const record = (kind: string) => (message: unknown) => {
      raised.push({
        kind,
        message: String(message),
        inline: inlineStatusLive(),
      });
      return "toast-id";
    };
    info.mockReset().mockImplementation(record("info"));
    success.mockReset().mockImplementation(record("success"));
    resetFileUndo();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    info.mockReset();
    success.mockReset();
  });

  it("says a mode set on a file with an ACL once the dialog has closed", async () => {
    const { dialogs } = await mount({ kind: "local" });
    const acl = { ...script, permissions: "rw-r-----+" };
    await act(async () => dialogs.open("permissions", acl));
    await type("permissions-octal", "644");
    await click("permissions-apply");
    expect(raised).toEqual([
      {
        kind: "success",
        message: "Permissions updated for “deploy.sh”",
        inline: false,
      },
    ]);
  });

  it("says an owner change whose old owner is unknown once the dialog has closed", async () => {
    const { dialogs } = await mount({ kind: "local" });
    await act(async () => dialogs.open("owner", { ...script, owner: undefined }));
    await type("owner-uid", "0");
    await click("owner-apply");
    expect(raised).toEqual([
      { kind: "success", message: "Owner updated for “deploy.sh”", inline: false },
    ]);
  });

  it("says a change with no place to undo on once the dialog has closed", async () => {
    const { dialogs } = await mount(null);
    await act(async () => dialogs.open("permissions", script));
    await type("permissions-octal", "644");
    await click("permissions-apply");
    expect(raised.map((r) => [r.kind, r.inline])).toEqual([["success", false]]);
  });

  it("raises only the Undo toast when Undo is offered, once the dialog has closed", async () => {
    const { dialogs } = await mount({ kind: "local" });
    await act(async () => dialogs.open("permissions", script));
    await type("permissions-octal", "644");
    await click("permissions-apply");
    expect(raised).toEqual([
      {
        kind: "info",
        message: "Permissions of “deploy.sh” changed to rw-r--r--",
        inline: false,
      },
    ]);
  });
});
