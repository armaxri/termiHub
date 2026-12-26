/**
 * Names, not settings (#5770): a workspace row shows its name on one line
 * (#8114); its description and how many tabs it opens are its tooltip, which
 * is also the row's accessible description.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { WorkspaceListItem, workspaceRowTooltip } from "./WorkspaceListItem";
import type { WorkspaceSummary } from "@/types/workspace";
import { rowTip } from "@/test/sharedRow";

let container: HTMLDivElement;
let root: Root;

function render(
  workspace: WorkspaceSummary,
  extra: { heldImports?: number; active?: boolean } = {}
) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <WorkspaceListItem
          workspace={workspace}
          onLaunch={vi.fn()}
          onShowTabs={vi.fn()}
          onRevert={vi.fn()}
          onOpenInNewWindow={vi.fn()}
          onEdit={vi.fn()}
          onRename={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          {...extra}
        />
      </TooltipProvider>
    );
  });
}

describe("WorkspaceListItem — names, not settings (#5770)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the name; the description and the tab count are its tooltip", () => {
    render({ id: "ws-1", name: "Dev", description: "Daily layout", connectionCount: 3 });
    const row = container.querySelector('[data-testid="workspace-item-ws-1"]')!;
    expect(row.textContent).toBe("Dev");
    expect(container.querySelector('[data-testid="workspace-description-ws-1"]')).toBeNull();
    expect(rowTip("workspace-item-ws-1")).toEqual(["Daily layout", "Opens 3 tabs"]);
    // Its icon, then its name, as a connection row.
    expect(row.querySelector("svg")).not.toBeNull();
  });

  it("says only what it opens without a description", () => {
    render({ id: "ws-1", name: "Dev", connectionCount: 1 });
    expect(rowTip("workspace-item-ws-1")).toEqual(["Opens 1 tab"]);
  });

  it("marks a workspace whose imported tabs wait for confirmation (#8545)", () => {
    render({ id: "ws-1", name: "Release", connectionCount: 3 }, { heldImports: 2 });
    const mark = container.querySelector('[data-testid="workspace-held-ws-1"]')!;
    // The shared "Blocked" mark of every list: its glyph, its words.
    expect(mark.getAttribute("aria-label")).toBe(
      "Blocked · 2 imported commands or connections wait for your confirmation"
    );
    expect(mark.classList.contains("tree-row-mark--warning")).toBe(true);
    expect(mark.querySelector("svg")).not.toBeNull();
    expect(rowTip("workspace-item-ws-1")[0]).toBe(
      "Blocked · 2 imported commands or connections wait for your confirmation"
    );
  });

  it("lets the held mark win over Active, and says both (#8545)", () => {
    render({ id: "ws-1", name: "Release", connectionCount: 1 }, { heldImports: 1, active: true });
    expect(container.querySelector('[data-testid="workspace-held-ws-1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="workspace-active-ws-1"]')).toBeNull();
    expect(rowTip("workspace-item-ws-1")[0]).toContain(
      "1 imported command or connection waits for your confirmation"
    );
    expect(rowTip("workspace-item-ws-1")[0]).toContain("Active");
  });

  it("carries no held mark once everything is confirmed", () => {
    render({ id: "ws-1", name: "Release", connectionCount: 1 }, { heldImports: 0 });
    expect(container.querySelector('[data-testid="workspace-held-ws-1"]')).toBeNull();
  });
});

describe("workspaceRowTooltip", () => {
  it("counts tabs, and groups when there is more than one", () => {
    expect(workspaceRowTooltip({ id: "a", name: "A", connectionCount: 1 })).toEqual([
      "Opens 1 tab",
    ]);
    expect(workspaceRowTooltip({ id: "a", name: "A", connectionCount: 4, groupCount: 2 })).toEqual([
      "Opens 4 tabs in 2 groups",
    ]);
    expect(workspaceRowTooltip({ id: "a", name: "A", connectionCount: 0 })).toEqual([]);
  });
});
