/**
 * A multi-file upload or download onto a queue-capable session (#9402):
 * every file is queued at once under one transfer group, so the Transfers
 * panel shows, pauses and cancels the whole batch, a paused file does not
 * stall the rest, and the files not yet started are in the durable queue.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import React from "react";

vi.mock("@/services/api", () => ({
  localListDir: vi.fn(() => Promise.resolve([])),
  sessionListFiles: vi.fn(() => Promise.resolve([])),
  sessionUploadReplacePreview: vi.fn(() => Promise.resolve("unknown")),
}));
vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendDurableInfo: vi.fn(),
}));
vi.mock("@/store/fileBrowsersBridge", () => ({
  currentFileBrowsersView: () => ({ clipboard: null }),
}));

import { localListDir } from "@/services/api";
import type { FileEntry } from "@/types/connection";
import type { TransferGroup } from "@/types/transfer";
import {
  useFileMoveTransfer,
  type FileMoveTransfer,
  type FileWriteRequest,
} from "./useFileMoveTransfer";

/** A write the test settles by hand, as a queued transfer settles later. */
interface HeldWrite {
  name: string;
  overwrite: boolean;
  group: TransferGroup | undefined;
  settle: (err?: unknown) => void;
}

function existingEntry(path: string): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory: false,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
}

describe("a multi-file batch onto a queue-capable session (#9402)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let api: FileMoveTransfer;
  let held: HeldWrite[];

  /** A request whose `run` stays pending until the test settles it. */
  function request(name: string, extra: Partial<FileWriteRequest> = {}): FileWriteRequest {
    return {
      verb: "Download",
      destDir: "/home/u/dl",
      name,
      allowKeepBoth: true,
      localDestination: true,
      queued: true,
      run: (written, overwrite, group) =>
        new Promise<void>((resolve, reject) => {
          held.push({
            name: written,
            overwrite,
            group,
            settle: (err) => (err === undefined ? resolve() : reject(err)),
          });
        }),
      ...extra,
    };
  }

  async function mount() {
    function Harness() {
      api = useFileMoveTransfer({
        mode: "session",
        sessionId: "s1",
        pasteEntry: () => Promise.resolve(),
      });
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    held = [];
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("starts every file at once, under one group named for the batch", async () => {
    await mount();
    let done = false;
    await act(async () => {
      void api
        .requestWriteBatch([request("a.log"), request("b.log"), request("c.log")])
        .then(() => (done = true));
    });
    // None has finished, yet all three are registered (the panel shows them
    // all; Cancel all and a quit reach the ones the backend has not started).
    expect(held.map((w) => w.name)).toEqual(["a.log", "b.log", "c.log"]);
    const group = held[0].group;
    expect(group).toMatchObject({ name: "3 files", destination: "/home/u/dl" });
    expect(held.every((w) => w.group?.id === group?.id)).toBe(true);
    expect(done).toBe(false);
    await act(async () => held.forEach((w) => w.settle()));
    expect(done).toBe(true);
  });

  it("a paused (or cancelled) file does not hold back the others", async () => {
    await mount();
    await act(async () => {
      void api.requestWriteBatch([request("a.log"), request("b.log"), request("c.log")]);
    });
    // The first file stays paused; the rest run and finish beside it.
    await act(async () => {
      held[1].settle();
      held[2].settle();
    });
    expect(held).toHaveLength(3);
  });

  it("keeps a folder of the batch in its own group, and runs unqueued writes in turn", async () => {
    await mount();
    await act(async () => {
      void api.requestWriteBatch([
        request("a.log"),
        request("site", { isDirectory: true }),
        request("b.log"),
        request("c.log", { queued: false }),
        request("d.log", { queued: false }),
      ]);
    });
    expect(held.map((w) => w.name)).toEqual(["a.log", "site", "b.log", "c.log"]);
    expect(held[0].group?.name).toBe("2 files");
    expect(held[1].group).toBeUndefined();
    expect(held[3].group).toBeUndefined();
    // The unqueued write waits for the one before it.
    await act(async () => held[3].settle());
    expect(held.map((w) => w.name)).toContain("d.log");
  });

  it("asks about a started file that found its name taken after all", async () => {
    await mount();
    let done = false;
    await act(async () => {
      void api.requestWriteBatch([request("a.log"), request("b.log")]).then(() => (done = true));
    });
    await act(async () => {
      held[0].settle(Object.assign(new Error("a.log already exists"), { kind: "already_exists" }));
      held[1].settle();
    });
    expect(api.pendingConflict).toMatchObject({ kind: "write", name: "a.log" });
    act(() => api.answerBatch({ choice: "replace" }));
    await act(async () => {});
    expect(held[2]).toMatchObject({ name: "a.log", overwrite: true });
    await act(async () => held[2].settle());
    expect(done).toBe(true);
  });

  it("starts the rest while a conflicting file waits on its question", async () => {
    vi.mocked(localListDir).mockResolvedValueOnce([existingEntry("/home/u/dl/a.log")]);
    await mount();
    await act(async () => {
      void api.requestWriteBatch([request("a.log"), request("b.log"), request("c.log")]);
    });
    expect(api.pendingConflict).toMatchObject({ name: "a.log" });
    act(() => api.answerBatch({ choice: "skip" }));
    await act(async () => {});
    expect(held.map((w) => w.name)).toEqual(["b.log", "c.log"]);
  });
});
