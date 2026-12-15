/**
 * The file-list display pipeline shared by the sidebar file browser and the
 * transfer view's panes (#6643): hidden filter, sort, text filter, columns.
 */
import { describe, it, expect } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { FileEntry } from "@/types/connection";
import { nextFileSort } from "@/utils/fileBrowserNav";
import { fileListColumns, useFileListView } from "./useFileListView";

function entry(name: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    path: `/d/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    ...extra,
  } as FileEntry;
}

const ENTRIES = [
  entry("b.txt", { size: 300, modified: "2026-01-02T00:00:00Z" }),
  entry(".hidden", { size: 5 }),
  entry("a.txt", { size: 10, modified: "2026-03-01T00:00:00Z" }),
  entry("dir", { isDirectory: true, size: 0 }),
];

const names = (list: FileEntry[]) => list.map((e) => e.name);

/** Render `hook` with `props`; `rerender` re-renders with new props. */
function renderHook<P, R>(hook: (props: P) => R, { initialProps }: { initialProps?: P } = {}) {
  const result = { current: undefined as R };
  function Probe(props: { p: P }) {
    result.current = hook(props.p);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const rerender = (p: P) => act(() => root.render(createElement(Probe, { p })));
  rerender(initialProps as P);
  return { result, rerender };
}

describe("useFileListView", () => {
  it("hides dotfiles, sorts folders first by name and filters by text", () => {
    const { result, rerender } = renderHook(
      ({ q, hidden }) =>
        useFileListView(ENTRIES, {
          showHidden: hidden,
          sort: { key: "name", dir: "asc" },
          filterQuery: q,
        }),
      { initialProps: { q: "", hidden: false } }
    );
    expect(names(result.current.displayEntries)).toEqual(["dir", "a.txt", "b.txt"]);
    rerender({ q: "", hidden: true });
    expect(names(result.current.displayEntries)).toEqual(["dir", ".hidden", "a.txt", "b.txt"]);
    rerender({ q: "b.t", hidden: true });
    expect(names(result.current.displayEntries)).toEqual(["b.txt"]);
  });

  it("sorts by size and modified in both directions", () => {
    const view = (key: "size" | "modified", dir: "asc" | "desc") =>
      renderHook(() =>
        useFileListView(ENTRIES, { showHidden: false, sort: { key, dir }, filterQuery: "" })
      ).result.current.displayEntries;
    expect(names(view("size", "desc"))).toEqual(["dir", "b.txt", "a.txt"]);
    expect(names(view("modified", "asc"))).toEqual(["dir", "b.txt", "a.txt"]);
  });

  it("derives the columns from the unfiltered listing", () => {
    const { result } = renderHook(() =>
      useFileListView(ENTRIES, {
        showHidden: false,
        sort: { key: "name", dir: "asc" },
        filterQuery: "nothing-matches",
      })
    );
    expect(result.current.displayEntries).toEqual([]);
    expect(result.current.columns).toEqual({ modified: true, size: true });
  });
});

describe("fileListColumns", () => {
  it("shows a column only when some entry has data for it", () => {
    expect(fileListColumns([entry("x", { size: Number.NaN })])).toEqual({
      modified: false,
      size: false,
    });
  });
});

describe("nextFileSort", () => {
  it("flips the active column and starts a new one ascending", () => {
    expect(nextFileSort({ key: "name", dir: "asc" }, "name")).toEqual({ key: "name", dir: "desc" });
    expect(nextFileSort({ key: "name", dir: "desc" }, "size")).toEqual({ key: "size", dir: "asc" });
  });
});
