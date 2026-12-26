/**
 * The tab menu offers "Reopen closed tab" (#9149) with its shortcut, in every
 * tab kind's close section, while a closed tab is remembered.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const reopen = vi.fn();

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import { getActionAccelerator } from "@/services/keybindings";
import {
  recordClosedTab,
  resetClosedTabs,
  setReopenClosedTabHandler,
} from "@/utils/closedTabStack";
import { TabManagementClose } from "./TabManagementMenu";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function openMenu() {
  act(() =>
    root.render(
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <div data-testid="tab">tab</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TabManagementClose onClose={vi.fn()} />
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

beforeEach(() => {
  resetClosedTabs();
  reopen.mockClear();
  setReopenClosedTabHandler(reopen);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  setReopenClosedTabHandler(null);
  act(() => root.unmount());
  container.remove();
});

describe("tab menu Reopen closed tab (#9149)", () => {
  it("is left out while no tab was closed", () => {
    openMenu();
    expect(q("tab-context-close")).not.toBeNull();
    expect(q("tab-context-reopen-closed")).toBeNull();
  });

  it("is offered with its shortcut after a close, and reopens the tab", () => {
    recordClosedTab({
      title: "build",
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    openMenu();
    const item = q("tab-context-reopen-closed")!;
    expect(item.textContent).toContain("Reopen closed tab");
    expect(item.querySelector(".ui-menu__shortcut")?.textContent).toBe(
      getActionAccelerator("reopen-closed-tab")
    );
    act(() => item.click());
    expect(reopen).toHaveBeenCalledTimes(1);
  });
});
