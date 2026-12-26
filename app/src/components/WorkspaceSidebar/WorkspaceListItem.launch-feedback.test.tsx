/**
 * What a workspace row says about a launch and about a workspace that opens
 * nothing (#9276, #9277): only the launching row carries the shared on-its-way
 * mark ("Launching" with its spinner) and `aria-busy`; the other rows keep
 * their Launch icon, off, with the reason; a workspace that would open nothing
 * carries the shared warning mark before anyone launches it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import { rowTip } from "@/test/sharedRow";
import { WorkspaceListItem, type WorkspaceListItemProps } from "./WorkspaceListItem";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(extra: Partial<WorkspaceListItemProps> = {}) {
  const onLaunch = vi.fn();
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <WorkspaceListItem
          workspace={{ id: "ws-1", name: "Dev", connectionCount: 2 }}
          onLaunch={onLaunch}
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
  return { onLaunch };
}

describe("WorkspaceListItem — launch feedback (#9276)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("marks the launching row with the shared on-its-way mark and aria-busy", () => {
    render({ launching: true, launchingName: "Dev" });
    const mark = q("workspace-launching-ws-1")!;
    expect(mark.textContent).toBe("Launching");
    expect(mark.getAttribute("aria-label")).toBe("Launching “Dev”…");
    expect(mark.querySelector(".ui-spinner")).not.toBeNull();
    const row = q("workspace-item-ws-1")!;
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(row.getAttribute("aria-label")).toBe("Dev, Launching");
    expect(rowTip("workspace-item-ws-1")[0]).toBe("Launching “Dev”…");
  });

  it("keeps another row's Launch icon, off, with the reason and no spinner", () => {
    render({ launching: false, launchingName: "Prod" });
    expect(q("workspace-launching-ws-1")).toBeNull();
    expect(q("workspace-item-ws-1")!.hasAttribute("aria-busy")).toBe(false);
    const launch = q("workspace-launch-ws-1") as HTMLButtonElement;
    expect(launch.disabled).toBe(true);
    expect(launch.querySelector(".ui-spinner")).toBeNull();
    expect(tooltipOf(launch)).toBe("Wait for “Prod” to finish launching");
  });

  it("hands a double-click during a launch to the store, which says it was ignored", () => {
    const { onLaunch } = render({ launchingName: "Prod" });
    act(() => {
      q("workspace-item-ws-1")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onLaunch).toHaveBeenCalledWith("ws-1");
  });

  it("offers Launch with no mark while nothing launches", () => {
    render();
    expect(q("workspace-launching-ws-1")).toBeNull();
    const launch = q("workspace-launch-ws-1") as HTMLButtonElement;
    expect(launch.disabled).toBe(false);
    expect(tooltipOf(launch)).toBe("Launch");
  });
});

describe("WorkspaceListItem — opens nothing (#9277)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("warns at rest when its connections were deleted", () => {
    render({ opensNothing: "deleted" });
    const mark = q("workspace-opens-nothing-ws-1")!;
    expect(mark.getAttribute("aria-label")).toBe("Opens nothing: its connections were deleted");
    expect(mark.classList.contains("tree-row-mark--warning")).toBe(true);
    expect(mark.querySelector('[data-icon="warning"]')).not.toBeNull();
    expect(rowTip("workspace-item-ws-1")[0]).toBe("Opens nothing: its connections were deleted");
  });

  it("warns at rest when it has no tabs", () => {
    render({ opensNothing: "empty" });
    expect(q("workspace-opens-nothing-ws-1")!.getAttribute("aria-label")).toBe(
      "Opens nothing: it has no tabs"
    );
  });

  it("carries no warning when it opens something", () => {
    render({ opensNothing: null });
    expect(q("workspace-opens-nothing-ws-1")).toBeNull();
  });
});
