/**
 * A transfer pane's Change permissions offers Undo (#10181), the same toast
 * as the sidebar File browser's, which sets the old mode back on the pane's
 * side and re-lists the pane.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";

const info = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: (...a: unknown[]) => info(...a) } };
});
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let permissions = "rwxr-xr-x";
const localSetPermissions = vi.fn((_path: string, mode: number) => {
  permissions = mode === 0o755 ? "rwxr-xr-x" : "rw-r--r--";
  return Promise.resolve();
});
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  localListDir: () => Promise.resolve([entry()]),
  localSetPermissions: (p: string, m: number) => localSetPermissions(p, m),
}));

import { usePaneEntryActions, type PaneEntryActions } from "./usePaneEntryActions";
import { paneFileOps } from "./paneFileOps";
import type { PaneListing } from "./usePaneListing";
import { resetFileUndo } from "@/utils/fileMoveUndo";

function entry(): FileEntry {
  return {
    name: "run.sh",
    path: "/home/run.sh",
    isDirectory: false,
    size: 1,
    modified: "",
    permissions,
    writable: true,
  };
}

const refresh = vi.fn(() => Promise.resolve());

function listing(): PaneListing {
  return {
    path: "/home",
    entries: [entry()],
    loading: false,
    error: null,
    navigate: vi.fn(() => Promise.resolve()),
    refresh,
    retry: vi.fn(() => Promise.resolve()),
    dismissError: vi.fn(),
    up: vi.fn(() => Promise.resolve()),
    backTarget: null,
    forwardTarget: null,
    back: vi.fn(() => Promise.resolve()),
    forward: vi.fn(() => Promise.resolve()),
    ops: paneFileOps("local", null),
    undoPlace: { kind: "local" },
  };
}

let container: HTMLDivElement;
let root: Root;

async function mountActions(): Promise<PaneEntryActions> {
  let actions: PaneEntryActions | undefined;
  const pane = listing();
  function Harness() {
    actions = usePaneEntryActions("local", pane);
    return <>{actions.dialogs}</>;
  }
  await act(async () => root.render(<Harness />));
  return actions!;
}

const inBody = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

describe("transfer pane Change permissions Undo (#10181)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    permissions = "rwxr-xr-x";
    info.mockClear();
    refresh.mockClear();
    localSetPermissions.mockClear();
    resetFileUndo();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers Undo after Apply, which sets the old mode back", async () => {
    const actions = await mountActions();
    await act(async () => actions.rows.openAttribute("permissions", entry()));
    const octal = inBody("permissions-octal") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(octal, "644");
      octal.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => inBody("permissions-apply").click());
    await flushAsync();
    expect(localSetPermissions).toHaveBeenCalledWith("/home/run.sh", 0o644);

    const [message, options] = info.mock.calls[0] as [
      string,
      { testId: string; action: { onClick: () => void } },
    ];
    expect(message).toBe("Permissions of “run.sh” changed to rw-r--r--");
    expect(options.testId).toBe("file-move-undo");
    refresh.mockClear();
    await act(async () => options.action.onClick());
    await flushAsync();
    expect(localSetPermissions).toHaveBeenLastCalledWith("/home/run.sh", 0o755);
    expect(refresh).toHaveBeenCalled();
  });
});
