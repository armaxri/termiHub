import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WORKSPACES_PURPOSE, WorkspacesEmptyState } from "./WorkspacesEmptyState";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

function render(hasSavableTabs: boolean, onNew = vi.fn(), onSaveCurrent = vi.fn()) {
  act(() => {
    root.render(
      <WorkspacesEmptyState
        hasSavableTabs={hasSavableTabs}
        onNew={onNew}
        onSaveCurrent={onSaveCurrent}
      />
    );
  });
  return { onNew, onSaveCurrent };
}

describe("WorkspacesEmptyState (#6580)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says what a workspace is, with the shared title", () => {
    render(false);
    const empty = q("workspace-empty-message")!;
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No workspaces yet");
    expect(empty.textContent).toContain(WORKSPACES_PURPOSE);
    // No more "Click + New workspace" instructions in prose.
    expect(empty.textContent).not.toContain("Click");
  });

  it("offers Save current layout first when tabs are open", () => {
    const { onNew, onSaveCurrent } = render(true);
    const save = q("workspace-empty-save-current-btn")!;
    const create = q("workspace-empty-new-btn")!;
    expect(save.textContent).toBe("Save current layout");
    expect(save.classList.contains("ui-btn--primary")).toBe(true);
    expect(create.classList.contains("ui-btn--secondary")).toBe(true);
    act(() => save.click());
    expect(onSaveCurrent).toHaveBeenCalledTimes(1);
    act(() => create.click());
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("offers only New workspace when nothing is open", () => {
    const { onNew } = render(false);
    expect(q("workspace-empty-save-current-btn")).toBeNull();
    const create = q("workspace-empty-new-btn")!;
    expect(create.classList.contains("ui-btn--primary")).toBe(true);
    act(() => create.click());
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});
