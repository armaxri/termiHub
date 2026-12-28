/**
 * One tooltip per hover on a tab (#9751). The tab's own help (its full title,
 * port or path, its state, the pinned hint) is the shared `Tooltip`, opened from
 * the tab body; the ×, the pin and every badge keep their own. Hovering the ×
 * shows only "Close", never the tab's help on top of it, and nothing on the tab
 * carries a native `title`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";

// Stub the dnd-kit sortable wrapper so the Tab mounts without a DndContext.
vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

function makeTab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "t1",
    sessionId: "sess-1",
    title: "Lab router",
    connectionType: "serial",
    contentType: "terminal",
    config: { type: "serial", config: { port: "/dev/ttyUSB0" } },
    panelId: "panel-1",
    isActive: false,
    ...overrides,
  };
}

let root: Root | null = null;

function renderTab(tab: TerminalTab, props: Partial<React.ComponentProps<typeof Tab>> = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <Tab tab={tab} onActivate={() => {}} onClose={() => {}} {...props} />
      </TooltipProvider>
    );
  });
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Rest the mouse on `el` and let the tooltip delay pass. */
function hover(el: Element) {
  act(() => {
    el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
  });
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

/** The text of every tooltip on screen (Radix names each with one `role="tooltip"`). */
function shownTooltips(): string[] {
  return Array.from(document.querySelectorAll('[role="tooltip"]')).map(
    (el) => el.textContent ?? ""
  );
}

describe("Tab — one tooltip system (#9751)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.useFakeTimers();
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("puts no native title on the tab or anything in it", () => {
    renderTab(
      makeTab({
        spawned: true,
        connectionType: "remote-session",
        config: { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
        persistentConnectionId: "a1:def-1",
      }),
      { status: "connected", activity: "bell" }
    );
    const tab = q("tab-t1")!;
    expect(tab.hasAttribute("title")).toBe(false);
    expect(tab.querySelectorAll("[title]")).toHaveLength(0);
  });

  it("hovering the tab shows its full title, port and state in one tooltip", () => {
    renderTab(makeTab(), { status: "connected", activity: "output" });
    hover(q("tab-t1")!);
    const tips = shownTooltips();
    expect(tips).toHaveLength(1);
    expect(tips[0]).toContain("Lab router");
    expect(tips[0]).toContain("/dev/ttyUSB0");
    expect(tips[0]).toContain("Connected");
    expect(tips[0]).toContain("New output");
    // The harness reads it without hovering.
    expect(q("tab-t1")!.getAttribute("data-tooltip")).toBe(
      "Lab router · /dev/ttyUSB0\nConnected, New output"
    );
  });

  it("hovering the × shows only Close", () => {
    renderTab(makeTab());
    hover(q("tab-close-t1")!);
    expect(shownTooltips()).toEqual(["Close"]);
  });

  it("hovering the ∞ shows only its own shared tooltip", () => {
    renderTab(
      makeTab({
        connectionType: "remote-session",
        config: { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
        persistentConnectionId: "a1:def-1",
      })
    );
    hover(q("tab-persistent-badge-t1")!);
    const tips = shownTooltips();
    expect(tips).toHaveLength(1);
    expect(tips[0]).toContain("restarting this machine");
  });

  it("does not open the tab's tooltip on keyboard focus", () => {
    renderTab(makeTab({ isActive: true }));
    act(() => q("tab-t1")!.focus());
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(shownTooltips()).toEqual([]);
  });

  it("draws Spawned with the shared Badge and explains it in a shared tooltip", () => {
    renderTab(makeTab({ spawned: true }));
    const badge = q("tab-spawned-badge-t1")!;
    expect(badge.classList.contains("ui-badge")).toBe(true);
    expect(badge.classList.contains("ui-badge--info")).toBe(true);
    expect(badge.textContent).toBe("Spawned");
    hover(badge);
    expect(shownTooltips()).toEqual(["Spawned container"]);
  });
});
