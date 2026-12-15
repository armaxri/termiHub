import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { TerminalTab } from "@/types/terminal";

// Pinned tabs in an overflowing strip (#7073): they sit left of the scroller
// and stay there while the other tabs scroll. jsdom has no layout, so the
// geometry is faked: unpinned tabs are TAB_W wide in a VIEW_W-wide scroller,
// pinned tabs PIN_W wide in a STRIP_W-wide tablist.

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  horizontalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const focusTerminal = vi.fn();
vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    clearTerminal: vi.fn(),
    saveTerminalToFile: vi.fn().mockResolvedValue(undefined),
    copyTerminalToClipboard: vi.fn().mockResolvedValue(undefined),
    openTerminalInEditor: vi.fn(),
    focusTerminal,
  }),
}));
vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

const PANEL_ID = "panel-1";
const TAB_W = 120;
const VIEW_W = 400;
const STRIP_W = 800;
/** A pinned tab's width with its title; a test may widen it. */
let PIN_W = 120;
/** The tab minimum, which the pinned group leaves the unpinned tabs. */
const TAB_MIN = 120;
/** The pinned group's widest: the strip less one unpinned tab. */
const GROUP_CAP = STRIP_W - TAB_MIN;
/** A pinned tab's width icon-only. */
const ICON_W = 40;

function makeTab(id: string, isActive: boolean, pinned = false): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Production replica ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
    ...(pinned ? { pinned: true } : {}),
  };
}

/** `n` tabs, the first `pinned` of them pinned, tab `active` active. */
function makeTabs(n: number, pinned: number, active: number): TerminalTab[] {
  return Array.from({ length: n }, (_, i) => makeTab(`t${i}`, i === active, i < pinned));
}

const byTestId = (el: Element, id: string) => el.getAttribute("data-testid") === id;
const isScroller = (el: Element) => byTestId(el, "tab-bar-scroller");
const isGroup = (el: Element) => byTestId(el, "tab-bar-pinned");
const isStrip = (el: Element) => el.getAttribute("role") === "tablist";
const tabsIn = (el: Element) => Array.from(el.querySelectorAll('[role="tab"]'));
const pinW = (group: Element) =>
  group.classList.contains("tab-bar__pinned--compact") ? ICON_W : PIN_W;
const groupContent = (group: Element) => tabsIn(group).length * pinW(group);
const scrollLefts = new WeakMap<Element, number>();

function rect(left: number, width: number): DOMRect {
  const r = { left, right: left + width, top: 0, bottom: 35, width, height: 35, x: left, y: 0 };
  return { ...r, toJSON: () => r } as DOMRect;
}

const saved: Record<string, PropertyDescriptor | undefined> = {};
function fake(name: string, descriptor: PropertyDescriptor) {
  saved[name] = Object.getOwnPropertyDescriptor(Element.prototype, name);
  Object.defineProperty(Element.prototype, name, { configurable: true, ...descriptor });
}

function installGeometry() {
  const maxScroll = (el: Element) =>
    isScroller(el)
      ? Math.max(0, tabsIn(el).length * TAB_W - VIEW_W)
      : isGroup(el)
        ? Math.max(0, groupContent(el) - GROUP_CAP)
        : 0;
  fake("clientWidth", {
    get(this: Element) {
      if (isScroller(this)) return VIEW_W;
      if (isStrip(this)) return STRIP_W;
      if (isGroup(this)) return Math.min(groupContent(this), GROUP_CAP);
      return 0;
    },
  });
  fake("scrollWidth", {
    get(this: Element) {
      if (isScroller(this)) return tabsIn(this).length * TAB_W;
      if (isGroup(this)) return groupContent(this);
      return 0;
    },
  });
  fake("scrollLeft", {
    get(this: Element) {
      return scrollLefts.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      scrollLefts.set(this, Math.min(maxScroll(this), Math.max(0, v)));
    },
  });
  fake("getBoundingClientRect", {
    value(this: Element) {
      if (isScroller(this)) return rect(0, VIEW_W);
      if (isGroup(this)) return rect(0, Math.min(groupContent(this), GROUP_CAP));
      if (this.getAttribute("role") === "tab") {
        const scroller = this.closest('[data-testid="tab-bar-scroller"]');
        if (scroller) {
          const i = tabsIn(scroller).indexOf(this);
          return rect(i * TAB_W - (scrollLefts.get(scroller) ?? 0), TAB_W);
        }
        const group = this.closest('[data-testid="tab-bar-pinned"]');
        if (group) {
          const i = tabsIn(group).indexOf(this);
          const w = pinW(group);
          return rect(i * w - (scrollLefts.get(group) ?? 0), w);
        }
      }
      return rect(0, 0);
    },
  });
  saved.offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isScroller(this) ? VIEW_W : 0;
    },
  });
}

function restoreGeometry() {
  for (const [name, d] of Object.entries(saved)) {
    const proto = name === "offsetWidth" ? HTMLElement.prototype : Element.prototype;
    if (d) Object.defineProperty(proto, name, d);
    else delete (proto as unknown as Record<string, unknown>)[name];
  }
}

let container: HTMLDivElement;
let root: Root;
const setActiveTab = vi.fn();

function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const scroller = () => q("tab-bar-scroller")!;
const group = () => q("tab-bar-pinned");
const tabIds = (el: Element) => tabsIn(el).map((t) => t.getAttribute("data-testid"));

beforeEach(() => {
  PIN_W = 120;
  // jsdom does not inherit custom properties: the strip reads the tab minimum.
  const realStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    const style = realStyle(el, pseudo);
    const value = style.getPropertyValue.bind(style);
    style.getPropertyValue = (name: string) =>
      name === "--tab-min-width" ? `${TAB_MIN}px` : value(name);
    return style;
  });
  installGeometry();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  setActiveTab.mockClear();
  focusTerminal.mockClear();
  useAppStore.setState({ terminalSpawnErrors: {}, setActiveTab });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreGeometry();
  vi.restoreAllMocks();
});

describe("pinned tabs in an overflowing strip (#7073)", () => {
  it("renders no pinned group while nothing is pinned", () => {
    render(makeTabs(4, 0, 0));
    expect(group()).toBeNull();
    expect(tabIds(scroller())).toEqual(["tab-t0", "tab-t1", "tab-t2", "tab-t3"]);
  });

  it("puts the pinned tabs left of the scroller, in the same tablist and tab order", () => {
    render(makeTabs(10, 2, 9));
    const tablist = container.querySelector('[role="tablist"]')!;
    expect(tablist.contains(group())).toBe(true);
    expect(tablist.contains(scroller())).toBe(true);
    expect(tabIds(group()!)).toEqual(["tab-t0", "tab-t1"]);
    expect(scroller().contains(group())).toBe(false);
    // The tablist still holds every tab, in the store's order.
    expect(tabIds(tablist)).toEqual(Array.from({ length: 10 }, (_, i) => `tab-t${i}`));
    // The pinned group comes first in the DOM, so the reading order is unchanged.
    expect(
      group()!.compareDocumentPosition(scroller()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("scrolls only the unpinned tabs to reveal the last one, and counts only them", () => {
    render(makeTabs(10, 2, 9));
    // Eight unpinned 120px tabs in a 400px scroller: the last one is revealed.
    expect(scroller().scrollLeft).toBe(8 * TAB_W - VIEW_W);
    // The pinned tabs did not move.
    expect(group()!.scrollLeft).toBe(0);
    expect(q("tab-t0")!.getBoundingClientRect().left).toBe(0);
    // Three whole unpinned tabs show (+ a cut one): five more, none of them pinned.
    expect(q("tab-bar-more")?.textContent).toContain("5 more");
  });

  it("keeps arrow-key focus moving across the pinned boundary", () => {
    render(makeTabs(6, 2, 0));
    const tablist = container.querySelector('[role="tablist"]') as HTMLElement;
    q("tab-t1")!.focus();
    act(() => {
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement).toBe(q("tab-t2"));
    act(() => {
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(document.activeElement).toBe(q("tab-t1"));
    act(() => {
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(document.activeElement).toBe(q("tab-t0"));
    // Only the active tab is a tab stop.
    expect(q("tab-t0")!.getAttribute("tabindex")).toBe("0");
    expect(q("tab-t2")!.getAttribute("tabindex")).toBe("-1");
  });

  it("lists the pinned tabs first in the tab list, then the hidden ones", async () => {
    render(makeTabs(10, 2, 9));
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    expect(document.querySelector('[data-testid="tab-bar-more-pinned-label"]')?.textContent).toBe(
      "Pinned"
    );
    const items = Array.from(document.querySelectorAll('[data-testid^="tab-bar-more-item-"]'));
    const ids = items.map((el) =>
      el.getAttribute("data-testid")!.replace("tab-bar-more-item-", "")
    );
    expect(ids.slice(0, 2)).toEqual(["t0", "t1"]);
    // Then the five hidden unpinned tabs, then the ones in view.
    expect(ids.slice(2, 7)).toEqual(["t2", "t3", "t4", "t5", "t6"]);
    expect(ids).toHaveLength(10);
  });

  it("keeps the pinned tabs' titles while they leave room for an unpinned tab", () => {
    PIN_W = 220;
    render(makeTabs(10, 3, 9));
    // 3 × 220 = 660px of the 680 the pinned tabs may take: titled.
    expect(group()!.classList.contains("tab-bar__pinned--compact")).toBe(false);
  });

  it("goes icon-only when the pinned tabs would crowd out the unpinned ones", () => {
    PIN_W = 360;
    render(makeTabs(10, 2, 9));
    // 2 × 360 = 720px > 680: icon-only, titles kept for assistive tech.
    expect(group()!.classList.contains("tab-bar__pinned--compact")).toBe(true);
    expect(q("tab-t0")!.textContent).toContain("Production replica t0");
  });

  it("scrolls an icon-only group that still does not fit to its active tab", () => {
    // Twenty 40px icons (800px) in a 680px group.
    PIN_W = 300;
    render(makeTabs(22, 20, 19));
    expect(group()!.classList.contains("tab-bar__pinned--compact")).toBe(true);
    // Tab 19 spans 760–800: the group scrolls to show its end.
    expect(group()!.scrollLeft).toBe(20 * ICON_W - GROUP_CAP);
  });
});

describe("an over-full pinned group (#7092)", () => {
  // Twenty 40px icons (800px) in a 680px group, two unpinned tabs that fit.
  const overfull = (active: number) => {
    PIN_W = 300;
    render(makeTabs(22, 20, active));
  };
  const scrollGroup = (left: number) =>
    act(() => {
      group()!.scrollLeft = left;
      group()!.dispatchEvent(new Event("scroll"));
    });
  const moreLabel = () => q("tab-bar-more")?.getAttribute("aria-label");

  it("counts the pinned tabs it scrolls away in N more", () => {
    overfull(19);
    // Scrolled to tab 3 (120px): tabs 0-2 are out of view, the unpinned tabs fit.
    expect(group()!.scrollLeft).toBe(120);
    expect(moreLabel()).toBe("3 more tabs");
    expect(group()!.classList.contains("tab-bar__pinned--fade-start")).toBe(true);
    expect(group()!.classList.contains("tab-bar__pinned--fade-end")).toBe(false);
    // Resting on a tab start: nothing is cut, nothing clipped.
    expect(group()!.style.clipPath).toBe("");
  });

  it("clips a tab cut by either edge and counts it as out of view", () => {
    overfull(5);
    scrollGroup(100);
    // Tab 2 (80-120) is cut by the start, tab 19 (760-800) by the end at 780.
    expect(group()!.style.clipPath).toBe("inset(0 20px 0 20px)");
    expect(group()!.style.getPropertyValue("--pinned-clip-left")).toBe("20px");
    expect(group()!.style.getPropertyValue("--pinned-clip-right")).toBe("20px");
    expect(moreLabel()).toBe("4 more tabs");
    expect(group()!.classList.contains("tab-bar__pinned--fade-start")).toBe(true);
    expect(group()!.classList.contains("tab-bar__pinned--fade-end")).toBe(true);
    // Back at the start: no clip at the start, no fade there.
    scrollGroup(0);
    expect(group()!.style.getPropertyValue("--pinned-clip-left")).toBe("");
    expect(group()!.classList.contains("tab-bar__pinned--fade-start")).toBe(false);
  });

  it("settles a free scroll on the nearest tab start", () => {
    vi.useFakeTimers();
    try {
      overfull(5);
      scrollGroup(90);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(group()!.scrollLeft).toBe(80);
    } finally {
      vi.useRealTimers();
    }
  });

  it("steps one tab per wheel notch", () => {
    // An unpinned tab is active: the group rests at its start.
    overfull(21);
    expect(group()!.scrollLeft).toBe(0);
    act(() => {
      group()!.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
    });
    expect(group()!.scrollLeft).toBe(ICON_W);
  });

  it("lists the pinned tabs out of view under Pinned, counted there", async () => {
    overfull(19);
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    expect(document.querySelector('[data-testid="tab-bar-more-pinned-label"]')?.textContent).toBe(
      "Pinned (3 not in view)"
    );
    // No unpinned tab is out of view, so there is no "N more" group.
    expect(document.querySelector('[data-testid="tab-bar-more-hidden-label"]')).toBeNull();
    const items = Array.from(document.querySelectorAll('[data-testid^="tab-bar-more-item-"]'));
    expect(items).toHaveLength(22);
  });
});
