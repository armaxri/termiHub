/**
 * A transfer pane's rename offers Undo (#9600), the same toast as the
 * sidebar File browser's, which renames the entry back on the pane's side.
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

let names: string[] = [];
const localRename = vi.fn((from: string, to: string) => {
  const base = (p: string) => p.split("/").pop()!;
  names = names.map((n) => (n === base(from) ? base(to) : n));
  return Promise.resolve();
});
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  localListDir: () => Promise.resolve(names.map((name) => entry(name))),
  localRename: (from: string, to: string) => localRename(from, to),
}));

import { usePaneFileActions, type PaneFileActions } from "./usePaneFileActions";
import { paneFileOps } from "./paneFileOps";
import type { PaneListing } from "./usePaneListing";
import { resetFileUndo } from "@/utils/fileMoveUndo";

function entry(name: string): FileEntry {
  return {
    name,
    path: `/home/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    writable: null,
  };
}

function listing(): PaneListing {
  return {
    path: "/home",
    entries: names.map(entry),
    loading: false,
    error: null,
    navigate: vi.fn(() => Promise.resolve()),
    refresh: vi.fn(() => Promise.resolve()),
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

async function mountActions(): Promise<PaneFileActions> {
  let actions: PaneFileActions | undefined;
  const pane = listing();
  function Harness() {
    actions = usePaneFileActions("local", pane);
    return null;
  }
  await act(async () => root.render(<Harness />));
  return actions!;
}

describe("transfer pane rename Undo (#9600)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    names = ["a.txt"];
    info.mockClear();
    localRename.mockClear();
    resetFileUndo();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers Undo after a rename, which renames the entry back", async () => {
    const actions = await mountActions();
    await act(async () => actions.rename(entry("a.txt"), "b.txt"));
    expect(names).toEqual(["b.txt"]);

    const [message, options] = info.mock.calls[0] as [
      string,
      { testId: string; action: { onClick: () => void } },
    ];
    expect(message).toBe("Renamed “a.txt” to “b.txt”");
    expect(options.testId).toBe("file-move-undo");
    await act(async () => options.action.onClick());
    await flushAsync();

    expect(localRename).toHaveBeenLastCalledWith("/home/b.txt", "/home/a.txt");
    expect(names).toEqual(["a.txt"]);
  });
});
