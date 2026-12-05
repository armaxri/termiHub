import { describe, it, expect } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useSiblingNames } from "./useSiblingNames";

/** Render the hook with `groups`, re-render with `next`; both results. */
function run(groups: string[][], next: string[][]): [string[] | undefined, string[] | undefined] {
  const seen: (string[] | undefined)[] = [];
  function Probe({ value }: { value: string[][] }) {
    seen.push(useSiblingNames(...value));
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Probe value={groups} />));
  act(() => root.render(<Probe value={next} />));
  act(() => root.unmount());
  return [seen[0], seen[seen.length - 1]];
}

describe("useSiblingNames (#6461)", () => {
  it("joins the groups in order", () => {
    const [names] = run([["Folder"], ["a", "b"]], [["Folder"], ["a", "b"]]);
    expect(names).toEqual(["Folder", "a", "b"]);
  });

  it("keeps its identity while the names stay the same", () => {
    // New arrays each render, as a list rebuilt by a filter or a store update.
    const [first, second] = run([["a", "b"]], [["a", "b"]]);
    expect(second).toBe(first);
  });

  it("changes when a name changes", () => {
    const [first, second] = run([["a", "b"]], [["a", "c"]]);
    expect(second).not.toBe(first);
    expect(second).toEqual(["a", "c"]);
  });

  it("is undefined for a level with nothing to tell apart", () => {
    expect(run([["only"]], [[]])).toEqual([undefined, undefined]);
  });
});
