/**
 * The tab list shows a tab's unseen output or bell (#8360): its row draws the
 * strip's mark, the shown tab's row never does, and the "N more" button says
 * and draws what its hidden tabs got.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import { TabListMenu } from "./TabListMenu";
import type { TabActivity } from "./tabActivity";

function makeTab(i: number): TerminalTab {
  return {
    id: `t${i}`,
    sessionId: `sess-${i}`,
    title: `Build ${i}`,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: i === 0,
  };
}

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

const ACTIVITY: Record<string, TabActivity> = { t0: "output", t1: "bell", t2: "output" };

function renderMenu() {
  const tabs = [0, 1, 2, 3].map(makeTab);
  act(() => {
    root.render(
      <TooltipProvider>
        <TabListMenu
          tabs={tabs}
          activeTabId="t0"
          hiddenCount={3}
          hiddenIds={["t1", "t2", "t3"]}
          titleOf={(t) => t.title}
          statusOf={() => "connected"}
          activityOf={(id) => ACTIVITY[id]}
          onSelect={vi.fn()}
        />
      </TooltipProvider>
    );
  });
}

async function openMenu() {
  const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
}

const rowMark = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="tab-bar-more-activity-${id}"]`);

describe("TabListMenu activity (#8360)", () => {
  it("names the hidden tabs' activity on the button and draws the bell first", () => {
    renderMenu();
    const more = container.querySelector<HTMLElement>('[data-testid="tab-bar-more"]')!;
    expect(more.getAttribute("aria-label")).toBe("3 more tabs, 1 bell, 1 with new output");
    const mark = container.querySelector<HTMLElement>('[data-testid="tab-bar-more-activity"]');
    expect(mark?.dataset.activity).toBe("bell");
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
  });

  it("marks each background row, never the shown tab's", async () => {
    renderMenu();
    await openMenu();
    expect(rowMark("t1")?.dataset.activity).toBe("bell");
    expect(rowMark("t1")?.getAttribute("aria-label")).toBe("Bell rang");
    expect(rowMark("t2")?.dataset.activity).toBe("output");
    expect(rowMark("t3")).toBeNull();
    // t0 is the shown tab: its output is in view.
    expect(rowMark("t0")).toBeNull();
  });
});
