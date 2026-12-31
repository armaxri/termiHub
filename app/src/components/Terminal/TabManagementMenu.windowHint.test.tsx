/**
 * "Move to window ▸" hints (#8681): each window shows its active tab title and
 * tab count, the way "Move to panel ▸" shows each panel's active tab, so the
 * windows can be told apart from the picker alone.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import { TabManagementMove } from "./TabManagementMenu";
import type { WindowInfo } from "@/types/window";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const hint = (testId: string) => q(testId)!.querySelector(".ui-menu__hint")?.textContent ?? null;

const WINDOWS: WindowInfo[] = [
  { label: "main", tabCount: 2, activeTabTitle: "zsh" },
  { label: "win-2", tabCount: 3, activeTabTitle: "build-server" },
  { label: "win-3", tabCount: 0, activeTabTitle: null },
];

function openWindowSubmenu() {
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
            onMoveToNewWindow={vi.fn()}
            onMoveToWindow={vi.fn()}
            windows={WINDOWS}
            currentWindowLabel="main"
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
  // The destinations are in "Move to ▸" (#9916).
  const trigger = q("tab-context-move-to")!;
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

describe("Move to window hints (#8681)", () => {
  it("names each window and shows its active tab, then its tab count", () => {
    openWindowSubmenu();
    expect(q("tab-context-move-window-win-2")!.textContent).toContain("Window 2");
    expect(hint("tab-context-move-window-win-2")).toBe("build-server · 3 tabs");
  });

  it("shows the count alone for a window without an active tab", () => {
    openWindowSubmenu();
    expect(hint("tab-context-move-window-win-3")).toBe("empty");
  });

  it("marks the current window instead of hinting it", () => {
    openWindowSubmenu();
    expect(q("tab-context-move-window-main")!.textContent).toContain("Main window");
    expect(hint("tab-context-move-window-main")).toBe("current");
  });
});
