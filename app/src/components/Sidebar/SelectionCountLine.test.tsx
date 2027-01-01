/**
 * The selection count's announcement (#9722): a live region that is mounted
 * before any selection and only changes its text, so a screen reader hears the
 * first "2 … selected" and the clear.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { pressEnterOn } from "@/test/keyboardActivate";
import { installFocusRecovery } from "@/services/focusRecovery";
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

/**
 * A list with the line above it, as the sidebars draw it: three rows, the
 * roving row (`tabIndex` 0) the one last focused, all three selected.
 */
function ListWithLine({ inTree = false }: { inTree?: boolean }) {
  const [selected, setSelected] = useState(["a", "b", "c"]);
  const [active, setActive] = useState("b");
  return (
    <div data-testid="scope">
      <SelectionCountLine
        count={selected.length}
        onClear={() => setSelected([])}
        noun="items"
        testIdPrefix="ws"
        inTree={inTree}
      />
      <div role="tree" aria-label="Items" aria-multiselectable="true">
        {["a", "b", "c"].map((id) => (
          <div
            key={id}
            role="treeitem"
            aria-selected={selected.includes(id)}
            tabIndex={id === active ? 0 : -1}
            onFocus={() => setActive(id)}
            data-testid={`row-${id}`}
          >
            {id}
          </div>
        ))}
      </div>
    </div>
  );
}

describe("SelectionCountLine focus after Clear (#10019)", () => {
  it("a keyboard Clear puts focus on the list's roving row, not the body", () => {
    act(() => root.render(<ListWithLine />));
    pressEnterOn(q("ws-clear")!);
    expect(q("ws-count")).toBeNull();
    expect(document.activeElement).toBe(q("row-b"));
  });

  it("a pointer Clear also leaves focus on the roving row", () => {
    act(() => root.render(<ListWithLine />));
    const clear = q("ws-clear")!;
    act(() => {
      clear.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      clear.focus();
      clear.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(document.activeElement).toBe(q("row-b"));
  });

  it("leaves focus alone when the list has no roving row", () => {
    act(() =>
      root.render(
        <SelectionCountLine count={2} onClear={() => {}} noun="items" testIdPrefix="ws" />
      )
    );
    const clear = q("ws-clear")!;
    pressEnterOn(clear);
    // The line stays (nothing cleared it) and focus stays on Clear.
    expect(document.activeElement).toBe(clear);
  });

  it("keeps Clear out of the Tab order inside a tree, where Escape on a row clears", () => {
    act(() => root.render(<ListWithLine inTree />));
    expect(q("ws-clear")!.tabIndex).toBe(-1);
  });

  it("the app's focus recovery leaves the row focused, not the activity bar", async () => {
    const nav = document.createElement("nav");
    nav.className = "activity-bar";
    nav.innerHTML = '<button data-view="automations" data-testid="ab-item">A</button>';
    document.body.prepend(nav);
    const aside = document.createElement("aside");
    aside.className = "sidebar";
    aside.setAttribute("data-view", "automations");
    container.replaceWith(aside);
    aside.appendChild(container);
    vi.useFakeTimers();
    const uninstall = installFocusRecovery();
    try {
      act(() => root.render(<ListWithLine />));
      pressEnterOn(q("ws-clear")!);
      // Past the recovery's frame and task.
      await vi.advanceTimersByTimeAsync(50);
      expect(document.activeElement).toBe(q("row-b"));
    } finally {
      uninstall();
      vi.useRealTimers();
      nav.remove();
      aside.replaceWith(container);
    }
  });
});
