/**
 * One row look (#7905): every sidebar and list row takes its hover, selected
 * and focus states from the shared row primitive (`ui/rowState.ts` +
 * `ui/row.css`), so a hovered, selected or focused row looks the same in
 * Connections, Automations, Workspaces, Services, Plugins and the rest.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { rowClassName, ROW_CLASS, ROW_JUST_SAVED_MS } from "./rowState";
import { treeItemRowClassName } from "@/components/Sidebar/TreeRow";
import { useJustSavedRow, type SavedRow } from "@/hooks/useJustSavedRow";

import { TreeFolderRow, TreeItemRow } from "@/components/Sidebar/TreeRow";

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

describe("rowClassName", () => {
  it("names the shared row", () => {
    expect(ROW_CLASS).toBe("ui-row");
    expect(rowClassName()).toBe("ui-row");
  });

  it("adds the selected and active modifiers", () => {
    expect(rowClassName({ selected: true })).toBe("ui-row ui-row--selected");
    expect(rowClassName({ active: true })).toBe("ui-row ui-row--active");
    expect(rowClassName({ selected: true, active: true })).toBe(
      "ui-row ui-row--selected ui-row--active"
    );
  });

  it("adds the density modifier (#7916)", () => {
    expect(rowClassName({ density: "tree" })).toBe("ui-row ui-row--tree");
    expect(rowClassName({ density: "two-line", selected: true })).toBe(
      "ui-row ui-row--two-line ui-row--selected"
    );
  });
});

describe("row density (#7916)", () => {
  it("tree rows take the tree density", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Prod"
          expanded={false}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
        />
      )
    );
    expect(container.querySelector(".connection-tree__folder")!.classList).toContain(
      "ui-row--tree"
    );
  });
});

describe("the just-saved row state (#7954)", () => {
  it("adds the one just-saved modifier", () => {
    expect(rowClassName({ justSaved: true })).toBe("ui-row ui-row--just-saved");
  });

  it("keeps the selection on a just-saved selected row, plus the wash", () => {
    expect(rowClassName({ selected: true, justSaved: true })).toBe(
      "ui-row ui-row--selected ui-row--just-saved"
    );
  });

  it("is the same on a tree row's wrapper", () => {
    expect(treeItemRowClassName({ justSaved: true }).split(" ")).toContain("ui-row--just-saved");
    expect(treeItemRowClassName().split(" ")).not.toContain("ui-row--just-saved");
  });
});

describe("useJustSavedRow", () => {
  function Probe({ saved, ready }: { saved: SavedRow | null; ready?: boolean }) {
    const justSaved = useJustSavedRow(saved, ready);
    return <span data-testid="probe">{justSaved ? `${justSaved.id}:${justSaved.seq}` : ""}</span>;
  }
  const probe = () => container.querySelector('[data-testid="probe"]')!.textContent;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("does not mark what was saved before the list mounted", () => {
    act(() => root.render(<Probe saved={{ id: "a", seq: 1 }} />));
    expect(probe()).toBe("");
  });

  it("marks a new save, then unmarks it once the fade has played out", () => {
    act(() => root.render(<Probe saved={null} />));
    act(() => root.render(<Probe saved={{ id: "a", seq: 1 }} />));
    expect(probe()).toBe("a:1");
    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS - 1));
    expect(probe()).toBe("a:1");
    act(() => vi.advanceTimersByTime(1));
    expect(probe()).toBe("");
    // Saving the same item again marks it again.
    act(() => root.render(<Probe saved={{ id: "a", seq: 2 }} />));
    expect(probe()).toBe("a:2");
  });

  it("holds the mark until the row is ready to show it", () => {
    act(() => root.render(<Probe saved={null} ready={false} />));
    act(() => root.render(<Probe saved={{ id: "a", seq: 1 }} ready={false} />));
    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS * 2));
    expect(probe()).toBe("a:1");
    act(() => root.render(<Probe saved={{ id: "a", seq: 1 }} ready />));
    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(probe()).toBe("");
  });
});

describe("TreeRow row states", () => {
  it("a tree item is a shared row and takes the selected state", () => {
    act(() =>
      root.render(
        <TreeItemRow buttonRef={() => {}} indentPx={8} ariaLevel={1} tabIndex={0} selected>
          x
        </TreeItemRow>
      )
    );
    const row = container.querySelector('[role="treeitem"]')!;
    expect(row.classList.contains("ui-row")).toBe(true);
    expect(row.classList.contains("ui-row--selected")).toBe(true);
  });

  it("a tree folder is a shared row", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Dev"
          expanded={false}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
        />
      )
    );
    const row = container.querySelector('[role="treeitem"]')!;
    expect(row.classList.contains("ui-row")).toBe(true);
  });
});
