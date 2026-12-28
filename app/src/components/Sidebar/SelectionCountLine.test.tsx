/**
 * The selection count's announcement (#9722): a live region that is mounted
 * before any selection and only changes its text, so a screen reader hears the
 * first "2 … selected" and the clear.
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SelectionCountLine } from "./SelectionCountLine";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(count: number, inTree = false): void {
  act(() =>
    root.render(
      <SelectionCountLine
        count={count}
        onClear={() => {}}
        noun="workspaces"
        testIdPrefix="ws"
        inTree={inTree}
      />
    )
  );
}

describe("SelectionCountLine announcement (#9722)", () => {
  it("mounts an empty polite region before any selection, with no visible line", () => {
    render(0);
    const region = q("ws-announcement");
    expect(region).not.toBeNull();
    expect(region!.getAttribute("role")).toBe("status");
    expect(region!.getAttribute("aria-live")).toBe("polite");
    expect(region!.textContent).toBe("");
    expect(q("ws-count")).toBeNull();
  });

  it("keeps the same region and changes only its text: 1 → 2 → 3 → 0", () => {
    render(1);
    const region = q("ws-announcement");
    expect(region!.textContent).toBe("");
    render(2);
    expect(q("ws-announcement")).toBe(region);
    expect(region!.textContent).toBe("2 workspaces selected");
    render(3);
    expect(region!.textContent).toBe("3 workspaces selected");
    render(0);
    expect(q("ws-announcement")).toBe(region);
    expect(region!.textContent).toBe("Selection cleared");
    expect(q("ws-count")).toBeNull();
  });

  it("announces a drop to one row as a clear", () => {
    render(2);
    render(1);
    expect(q("ws-announcement")!.textContent).toBe("Selection cleared");
  });

  it("the visible line is no live region and looks unchanged", () => {
    render(3);
    const line = q("ws-count")!;
    expect(line.getAttribute("role")).toBeNull();
    expect(line.getAttribute("aria-live")).toBeNull();
    expect(line.textContent).toContain("3 selected");
    // Only the count is spoken, never the Clear button.
    expect(q("ws-announcement")!.textContent).not.toContain("Clear");
  });

  it("inside a tree it renders no live region (the rows' aria-selected speak)", () => {
    render(3, true);
    expect(q("ws-announcement")).toBeNull();
    expect(q("ws-count")!.getAttribute("aria-hidden")).toBe("true");
  });
});
