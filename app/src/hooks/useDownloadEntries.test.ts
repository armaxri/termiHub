import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";
import type { FileWriteRequest } from "./useFileMoveTransfer";

const openMock = vi.hoisted(() =>
  vi.fn((_options: unknown): Promise<string | null> => Promise.resolve("/downloads"))
);
vi.mock("@/services/nativeDialog", () => ({
  open: (options: unknown) => openMock(options),
}));

import { downloadEntriesWords, useDownloadEntries } from "./useDownloadEntries";

const entry = (name: string, isDirectory = false): FileEntry => ({
  name,
  path: `/src/${name}`,
  isDirectory,
  size: 1,
  modified: "",
  permissions: null,
  writable: null,
});

const sub = entry("sub", true);

/**
 * A local browser's menu offers "Save a copy…" (#8933), so its folder picker and
 * its "already exists" question speak of a copy; a remote browser keeps
 * "Download" (#8945).
 */
describe("downloadEntriesWords", () => {
  it("words a local folder as a saved copy", () => {
    expect(downloadEntriesWords(true, [sub])).toEqual({
      pickerTitle: "Save a copy of “sub” to…",
      pickerLabel: "Save a copy of “sub”",
      verb: "Copy",
    });
  });

  it("words several local items as a saved copy", () => {
    expect(downloadEntriesWords(true, [sub, entry("a.txt")]).pickerTitle).toBe(
      "Save a copy of 2 items to…"
    );
  });

  it("keeps Download for a remote folder", () => {
    expect(downloadEntriesWords(false, [sub])).toEqual({
      pickerTitle: "Download “sub” to…",
      pickerLabel: "Download “sub”",
      verb: "Download",
    });
  });

  it("keeps Download for several remote items", () => {
    expect(downloadEntriesWords(false, [sub, entry("a.txt")]).pickerTitle).toBe(
      "Download 2 items to…"
    );
  });
});

describe("useDownloadEntries", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    openMock.mockClear();
    openMock.mockImplementation(() => Promise.resolve("/downloads"));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function run(local: boolean, entries: FileEntry[], queued = false) {
    const requestWriteBatch = vi.fn((_requests: FileWriteRequest[]) => Promise.resolve());
    const downloadEntryTo = vi.fn(() => Promise.resolve());
    let download: ((entries: FileEntry[]) => Promise<void>) | undefined;
    function Harness() {
      download = useDownloadEntries({ local, queued, downloadEntryTo, requestWriteBatch });
      return null;
    }
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await download!(entries);
    });
    return { requestWriteBatch, downloadEntryTo };
  }

  it("opens a Save a copy picker and asks a copy question in a local browser", async () => {
    const { requestWriteBatch } = await run(true, [sub]);
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Save a copy of “sub” to…", directory: true })
    );
    const [requests] = requestWriteBatch.mock.calls[0];
    expect(requests.map((r) => [r.verb, r.destDir, r.name])).toEqual([
      ["Copy", "/downloads", "sub"],
    ]);
  });

  it("opens a Download picker and asks a download question in a remote browser", async () => {
    const { requestWriteBatch } = await run(false, [sub]);
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Download “sub” to…", directory: true })
    );
    const [requests] = requestWriteBatch.mock.calls[0];
    expect(requests.map((r) => r.verb)).toEqual(["Download"]);
  });

  it("runs each entry's copy into the picked folder", async () => {
    const { requestWriteBatch, downloadEntryTo } = await run(true, [sub]);
    const [requests] = requestWriteBatch.mock.calls[0];
    await requests[0].run("sub", false);
    expect(downloadEntryTo).toHaveBeenCalledWith(sub, "/downloads", {
      destName: undefined,
      overwrite: false,
    });
  });

  it("marks every entry queued on a queue-capable session and hands on the group (#9402)", async () => {
    const a = entry("a.log");
    const { requestWriteBatch, downloadEntryTo } = await run(false, [a, entry("b.log")], true);
    const [requests] = requestWriteBatch.mock.calls[0];
    expect(requests.map((r) => r.queued)).toEqual([true, true]);
    const group = { id: "g", name: "2 files", destination: "/downloads" };
    await requests[0].run("a.log", false, group);
    expect(downloadEntryTo).toHaveBeenCalledWith(a, "/downloads", {
      destName: undefined,
      overwrite: false,
      group,
    });
  });

  it("does nothing when the picker is cancelled", async () => {
    openMock.mockImplementation(() => Promise.resolve(null));
    const { requestWriteBatch } = await run(true, [sub]);
    expect(requestWriteBatch).not.toHaveBeenCalled();
  });
});
