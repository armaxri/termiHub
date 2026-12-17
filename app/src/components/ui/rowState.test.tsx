/**
 * One row look (#7905): every sidebar and list row takes its hover, selected
 * and focus states from the shared row primitive (`ui/rowState.ts` +
 * `ui/row.css`), so a hovered, selected or focused row looks the same in
 * Connections, Automations, Workspaces, Services, Plugins and the rest.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { rowClassName, ROW_CLASS } from "./rowState";
import { SidebarListItem } from "@/components/SidebarListItem";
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
    expect(rowClassName({ density: "list", selected: true })).toBe(
      "ui-row ui-row--list ui-row--selected"
    );
  });
});

describe("row density (#7916)", () => {
  it("tree rows take the tree density, SidebarListItem rows the list density", () => {
    act(() =>
      root.render(
        <>
          <SidebarListItem testId="list" name="Deploy" actions={null} />
          <TreeFolderRow
            buttonRef={() => {}}
            label="Prod"
            expanded={false}
            indentPx={8}
            ariaLevel={1}
            tabIndex={0}
          />
        </>
      )
    );
    expect(container.querySelector('[data-testid="list"]')!.classList).toContain("ui-row--list");
    expect(container.querySelector(".connection-tree__folder")!.classList).toContain(
      "ui-row--tree"
    );
  });
});

describe("SidebarListItem row states", () => {
  it("is a shared row", () => {
    act(() => root.render(<SidebarListItem testId="row" name="Deploy" actions={null} />));
    const row = container.querySelector('[data-testid="row"]')!;
    expect(row.classList.contains("ui-row")).toBe(true);
    expect(row.classList.contains("ui-row--selected")).toBe(false);
    expect(row.hasAttribute("aria-current")).toBe(false);
  });

  it("takes the shared selected state from `selected`", () => {
    act(() => root.render(<SidebarListItem testId="row" name="Deploy" actions={null} selected />));
    const row = container.querySelector('[data-testid="row"]')!;
    expect(row.classList.contains("ui-row--selected")).toBe(true);
  });

  it("marks `active` without a second selection style", () => {
    act(() => root.render(<SidebarListItem testId="row" name="Deploy" actions={null} active />));
    const row = container.querySelector('[data-testid="row"]')!;
    expect(row.classList.contains("ui-row--active")).toBe(true);
    expect(row.classList.contains("ui-row--selected")).toBe(false);
    expect(row.getAttribute("aria-current")).toBe("true");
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
