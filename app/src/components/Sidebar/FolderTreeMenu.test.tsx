import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { folderTreeMenuEntries, FolderTreeMenuItems } from "./FolderTreeMenu";
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "@/components/ui";

const base = { testIdPrefix: "x-list", onCollapseAll: vi.fn(), onExpandAll: vi.fn() };
const ids = (hasFolders: boolean, onSortByName?: () => void) =>
  folderTreeMenuEntries({ ...base, hasFolders, onSortByName }).map((e) => e.id);

describe("folderTreeMenuEntries (#9894)", () => {
  it("offers Collapse all and Expand all when the list has folders", () => {
    expect(ids(true, vi.fn())).toEqual(["collapse-all", "expand-all", "sort-sep", "sort-by-name"]);
    expect(ids(true)).toEqual(["collapse-all", "expand-all"]);
  });

  it("leaves both rows and their separator out when the list has no folders", () => {
    expect(ids(false, vi.fn())).toEqual(["sort-by-name"]);
    expect(ids(false)).toEqual([]);
  });

  it("never shows a greyed folder row", () => {
    for (const hasFolders of [true, false]) {
      const entries = folderTreeMenuEntries({ ...base, hasFolders, onSortByName: vi.fn() });
      expect(entries.some((e) => e.type !== "separator" && "disabled" in e && e.disabled)).toBe(
        false
      );
    }
  });
});

describe("FolderTreeMenuItems (#9894)", () => {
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

  function renderItems(hasFolders: boolean) {
    act(() =>
      root.render(
        <DropdownMenuRoot open>
          <DropdownMenuTrigger>open</DropdownMenuTrigger>
          <DropdownMenuContent data-testid="menu">
            <FolderTreeMenuItems {...base} hasFolders={hasFolders} />
          </DropdownMenuContent>
        </DropdownMenuRoot>
      )
    );
  }
  const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);

  it("renders the two rows, enabled, when there are folders", () => {
    renderItems(true);
    expect(q("x-list-collapse-all")).not.toBeNull();
    expect(q("x-list-expand-all")).not.toBeNull();
    expect(q("x-list-collapse-all")!.hasAttribute("data-disabled")).toBe(false);
  });

  it("renders nothing when there are no folders", () => {
    renderItems(false);
    expect(q("x-list-collapse-all")).toBeNull();
    expect(q("x-list-expand-all")).toBeNull();
    expect(q("menu")!.querySelectorAll('[role="menuitem"], [role="separator"]')).toHaveLength(0);
  });
});
