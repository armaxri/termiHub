/**
 * "Move to tab group ▸" (#9418): the tab menu moves a tab to another tab group
 * without dragging it. The submenu lists the window's other groups, then
 * "New tab group"; with one group the lone item "Move to new tab group" says it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import type { TabGroupChoice } from "@/utils/tabGroupMove";
import { STRIP_ONLY_TAB_ITEMS } from "./terminalTabMenuItems";
import { TabManagementMove } from "./TabManagementMenu";

let container: HTMLDivElement;
let root: Root;

const LAB: TabGroupChoice[] = [{ id: "g-lab", name: "Lab", color: "#22c55e" }];

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function openMenu(
  onMoveToTabGroup: ((target: unknown) => void) | undefined,
  tabGroupTargets: readonly TabGroupChoice[] = LAB
) {
  act(() =>
    root.render(
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <div data-testid="tab">tab</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TabManagementMove
            onMoveLeft={vi.fn()}
            onMoveRight={vi.fn()}
            tabGroupTargets={tabGroupTargets}
            onMoveToTabGroup={onMoveToTabGroup}
          />
        </ContextMenuContent>
      </ContextMenuRoot>
    )
  );
  act(() => {
    q("tab")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

function openGroupSubmenu() {
  const trigger = q("tab-context-move-group")!;
  act(() => trigger.focus());
  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Move to tab group (#9418)", () => {
  it("lists the other groups by name, then New tab group, and moves to the one picked", () => {
    const move = vi.fn();
    openMenu(move);
    expect(q("tab-context-move-group")!.textContent).toContain("Move to tab group");
    openGroupSubmenu();
    // Each other group by name, with its colour dot.
    const lab = q("tab-context-move-group-g-lab")!;
    expect(lab.textContent).toContain("Lab");
    expect(lab.querySelector<HTMLElement>(".tab-group-chip__dot")!.style.backgroundColor).toBe(
      "rgb(34, 197, 94)"
    );
    expect(q("tab-context-move-group-new")!.textContent).toContain("New tab group");
    act(() => q("tab-context-move-group-g-lab")!.click());
    expect(move).toHaveBeenCalledWith({ kind: "existing", groupId: "g-lab" });
  });

  it("New tab group moves the tab to a new group", () => {
    const move = vi.fn();
    openMenu(move);
    openGroupSubmenu();
    act(() => q("tab-context-move-group-new")!.click());
    expect(move).toHaveBeenCalledWith({ kind: "new" });
  });

  it("with one group, offers only Move to new tab group", () => {
    const move = vi.fn();
    openMenu(move, []);
    expect(q("tab-context-move-group")).toBeNull();
    expect(q("tab-context-move-group-new")!.textContent).toContain("Move to new tab group");
    act(() => q("tab-context-move-group-new")!.click());
    expect(move).toHaveBeenCalledWith({ kind: "new" });
  });

  it("is left out when the tab cannot move", () => {
    openMenu(undefined);
    expect(q("tab-context-move-group")).toBeNull();
    expect(q("tab-context-move-group-new")).toBeNull();
  });

  it("is one of the strip's move items", () => {
    expect(STRIP_ONLY_TAB_ITEMS).toContain("tab-context-move-group");
    expect(STRIP_ONLY_TAB_ITEMS).toContain("tab-context-move-group-new");
  });
});
