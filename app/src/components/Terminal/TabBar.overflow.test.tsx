import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { STATUS_LABELS } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { TerminalTab } from "@/types/terminal";
import type { TunnelState } from "@/types/tunnel";
import type { ServerState } from "@/types/embeddedServer";
import { useNetworkToolRunStates } from "@/components/NetworkTools/networkToolRunState";

// The overflow affordances of the tab strip (#6393). jsdom has no layout, so
// the strip's geometry is faked: tabs are TAB_W wide, end to end, in a
// VIEW_W-wide scroller whose scrollLeft is clamped like a browser's.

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

// Counts each Tab's renders (#6586): the real Tab, wrapped.
const tabRenders = new Map<string, number>();
vi.mock("./Tab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./Tab")>();
  function CountedTab(props: React.ComponentProps<typeof actual.Tab>) {
    tabRenders.set(props.tab.id, (tabRenders.get(props.tab.id) ?? 0) + 1);
    return <actual.Tab {...props} />;
  }
  return { ...actual, Tab: CountedTab };
});

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

const PANEL_ID = "panel-1";
let TAB_W = 120;
/** The strip's width; a test may resize it (#6410). */
let VIEW_W = 400;
/** The strip's sub-pixel width, when it differs from the rounded `clientWidth` (#6694). */
let VIEW_EXACT_W: number | null = null;
const FADE_W = 24;

function makeTab(id: string, isActive: boolean): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Production replica ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
  };
}

function makeTabs(n: number, activeIndex: number): TerminalTab[] {
  return Array.from({ length: n }, (_, i) => makeTab(`t${i}`, i === activeIndex));
}

const isScroller = (el: Element) => el.getAttribute("data-testid") === "tab-bar-scroller";
const tabsIn = (scroller: Element) => Array.from(scroller.querySelectorAll('[role="tab"]'));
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
  fake("clientWidth", {
    get(this: Element) {
      return isScroller(this) ? VIEW_W : 0;
    },
  });
  fake("scrollWidth", {
    get(this: Element) {
      return isScroller(this) ? tabsIn(this).length * TAB_W : 0;
    },
  });
  fake("scrollLeft", {
    get(this: Element) {
      return scrollLefts.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      const max = isScroller(this) ? Math.max(0, tabsIn(this).length * TAB_W - VIEW_W) : 0;
      scrollLefts.set(this, Math.min(max, Math.max(0, v)));
    },
  });
  fake("getBoundingClientRect", {
    value(this: Element) {
      if (isScroller(this)) return rect(0, VIEW_EXACT_W ?? VIEW_W);
      const scroller = this.closest('[data-testid="tab-bar-scroller"]');
      if (scroller && this.getAttribute("role") === "tab") {
        const i = tabsIn(scroller).indexOf(this);
        return rect(i * TAB_W - (scrollLefts.get(scroller) ?? 0), TAB_W);
      }
      return rect(0, 0);
    },
  });
  saved.offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (isScroller(this)) return VIEW_W;
      return this.classList.contains("tab-bar__fade") ? FADE_W : 0;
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
const fadeShown = (side: "start" | "end") =>
  q(`tab-bar-fade-${side}`)!.classList.contains("tab-bar__fade--shown");

beforeEach(() => {
  installGeometry();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  setActiveTab.mockClear();
  tabRenders.clear();
  focusTerminal.mockClear();
  useAppStore.setState({ terminalSpawnErrors: {}, setActiveTab });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreGeometry();
  vi.restoreAllMocks();
});

describe("TabBar overflow (#6393)", () => {
  it("shows neither fades nor the tab list while the tabs fit", () => {
    render(makeTabs(2, 0));
    expect(fadeShown("start")).toBe(false);
    expect(fadeShown("end")).toBe(false);
    expect(q("tab-bar-more")).toBeNull();
  });

  it("scrolls the active tab into view and offers the hidden ones", () => {
    render(makeTabs(10, 9));
    // Ten 120px tabs in a 400px strip: the last (active) one is revealed.
    expect(scroller().scrollLeft).toBe(10 * TAB_W - VIEW_W);
    expect(fadeShown("start")).toBe(true);
    expect(fadeShown("end")).toBe(false);
    const more = q("tab-bar-more");
    expect(more?.textContent).toContain("7 more");
    expect(more?.getAttribute("aria-label")).toBe("7 more tabs");
  });

  it("scrolls a newly activated tab into view, at a tab boundary (#6403 review)", () => {
    render(makeTabs(10, 9));
    render(makeTabs(10, 2));
    // Tab 2 spans 240–360; the strip starts with it, never part-way into a tab.
    expect(scroller().scrollLeft).toBe(2 * TAB_W);
    expect(fadeShown("start")).toBe(true);
    expect(fadeShown("end")).toBe(true);
  });

  it("updates the fades as the strip is scrolled", () => {
    render(makeTabs(10, 0));
    expect(fadeShown("start")).toBe(false);
    expect(fadeShown("end")).toBe(true);
    act(() => {
      scroller().scrollLeft = 10 * TAB_W;
      scroller().dispatchEvent(new Event("scroll"));
    });
    expect(fadeShown("start")).toBe(true);
    expect(fadeShown("end")).toBe(false);
  });

  it("turns a vertical wheel notch into a step of one whole tab (#6403 review)", () => {
    render(makeTabs(10, 0));
    const wheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    act(() => {
      scroller().dispatchEvent(wheel);
    });
    expect(scroller().scrollLeft).toBe(TAB_W);
    expect(wheel.defaultPrevented).toBe(true);
    // Small trackpad deltas add up to a step.
    act(() => {
      scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: 20, cancelable: true }));
    });
    expect(scroller().scrollLeft).toBe(TAB_W);
    act(() => {
      scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: 30, cancelable: true }));
    });
    expect(scroller().scrollLeft).toBe(2 * TAB_W);
  });

  it("keeps the active tab in view when the strip is resized (#6410)", () => {
    render(makeTabs(10, 9));
    expect(scroller().scrollLeft).toBe(10 * TAB_W - VIEW_W);
    // The panel narrows (a split, a window resize): the strip re-lays out.
    VIEW_W = 300;
    try {
      act(() => {
        scroller().dispatchEvent(new Event("scroll"));
      });
      const active = q("tab-t9")!.getBoundingClientRect();
      expect(active.left).toBeGreaterThanOrEqual(0);
      expect(active.right).toBeLessThanOrEqual(VIEW_W);
    } finally {
      VIEW_W = 400;
    }
  });

  it("clips a tab cut by the end of the strip and counts it as hidden (#6403 review)", () => {
    render(makeTabs(10, 0));
    // 400px of 120px tabs: three whole ones, the fourth (360–480) cut at 400.
    expect(scroller().style.clipPath).toBe("inset(0 40px 0 0px)");
    expect(q("tab-bar-more")?.textContent).toContain("7 more");
  });

  it("counts a tab it does not clip as shown, to the sub-pixel (#6694)", () => {
    // A 239.45px strip reads 239 as clientWidth. Two 120.2px tabs end at
    // 240.4: within a pixel of the real edge, so the second is neither
    // clipped nor hidden, and "N more" counts only the third.
    TAB_W = 120.2;
    VIEW_W = 239;
    VIEW_EXACT_W = 239.45;
    try {
      render(makeTabs(3, 0));
      expect(scroller().style.clipPath).toBe("");
      expect(q("tab-bar-more")?.textContent).toContain("1 more");
    } finally {
      TAB_W = 120;
      VIEW_W = 400;
      VIEW_EXACT_W = null;
    }
  });

  it("lists every tab, ticks the current one and switches on pick", async () => {
    render(makeTabs(10, 3));
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const menu = document.querySelector('[data-testid="tab-bar-more-menu"]');
    expect(menu).not.toBeNull();
    const items = Array.from(document.querySelectorAll('[data-testid^="tab-bar-more-item-"]'));
    // Tabs 1–3 are in view (120–480): the seven others come first, under the
    // button's own "7 more", then the ones in view (#6410).
    const order = ["t0", "t4", "t5", "t6", "t7", "t8", "t9", "t1", "t2", "t3"];
    expect(items.map((el) => el.getAttribute("data-testid"))).toEqual(
      order.map((id) => `tab-bar-more-item-${id}`)
    );
    const tabs = makeTabs(10, 3);
    expect(items.map((el) => el.textContent)).toEqual(
      order.map((id) => expect.stringContaining(tabs.find((t) => t.id === id)!.title))
    );
    expect(document.querySelector('[data-testid="tab-bar-more-hidden-label"]')?.textContent).toBe(
      more.textContent?.trim()
    );
    expect(document.querySelector('[data-testid="tab-bar-more-in-view-label"]')?.textContent).toBe(
      "In view"
    );
    const current = document.querySelector('[data-testid="tab-bar-more-item-t3"]')!;
    expect(current.getAttribute("aria-checked")).toBe("true");
    const pick = document.querySelector<HTMLElement>('[data-testid="tab-bar-more-item-t8"]')!;
    await act(async () => {
      pick.click();
    });
    expect(setActiveTab).toHaveBeenCalledWith("t8", PANEL_ID);
    expect(focusTerminal).toHaveBeenCalledWith("t8");
  });

  it("re-renders no tab while scrolling only moves the clip (#6586)", async () => {
    render(makeTabs(40, 0));
    const before = new Map(tabRenders);
    const more = () => q("tab-bar-more")?.textContent;
    let hiddenBefore: string | null | undefined;
    // 20 scrolls of 3px: the same tabs stay hidden, only the
    // whole-tab clip moves. Each lands in its own frame.
    for (let i = 1; i <= 20; i++) {
      await act(async () => {
        scroller().scrollLeft = i * 3;
        scroller().dispatchEvent(new Event("scroll"));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      // The first tab is cut at the start, the fourth at the end.
      expect(scroller().style.clipPath).toBe(`inset(0 ${40 + i * 3}px 0 ${TAB_W - i * 3}px)`);
      // From the first scroll on the first tab counts as hidden too.
      hiddenBefore ??= more();
    }
    expect(more()).toBe(hiddenBefore);
    expect(tabRenders).toEqual(before);
  });

  it("re-renders no tab when a scroll changes only the hidden count (#6586)", () => {
    render(makeTabs(40, 0));
    const before = new Map(tabRenders);
    act(() => {
      scroller().scrollLeft = 5 * TAB_W;
      scroller().dispatchEvent(new Event("scroll"));
    });
    // The strip re-rendered ("N more" and the fades changed) but no tab did.
    expect(fadeShown("start")).toBe(true);
    expect(tabRenders).toEqual(before);
  });

  it("measures a burst of scroll events at most once per frame (#6586)", async () => {
    render(makeTabs(40, 0));
    // The titles' mount measure (one batch before paint, #6584) is not the burst's.
    await act(async () => {});
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect");
    act(() => {
      for (let i = 1; i <= 10; i++) {
        scroller().scrollLeft = i * 10;
        scroller().dispatchEvent(new Event("scroll"));
      }
    });
    // The first scroll is measured at once, the other nine wait for the frame.
    const once = rects.mock.calls.length;
    expect(once).toBeGreaterThan(0);
    expect(scroller().style.clipPath).toBe("inset(0 50px 0 110px)");
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    // One more measure for the whole burst, at its last offset.
    expect(rects.mock.calls.length).toBeLessThanOrEqual(2 * once);
    expect(scroller().style.clipPath).toBe("inset(0 20px 0 20px)");
  });
});

describe("TabBar overflow button, hidden tabs' state (#7935)", () => {
  it("carries the worst state of the tabs it hides, named in its label", () => {
    const tabs = makeTabs(10, 0);
    tabs[8] = { ...tabs[8], contentType: "remote-desktop" };
    act(() =>
      useAppStore.setState({
        terminalSpawnErrors: { t9: "Connection refused" },
        remoteDesktopStates: { t8: "serverClosed" },
      })
    );
    render(tabs);
    const more = q("tab-bar-more")!;
    // The strip's own mark: the failed tab wins over the ended desktop.
    const mark = q("tab-bar-more-state");
    expect(mark?.classList.contains("tab__state-dot--failed")).toBe(true);
    expect(more.getAttribute("data-state")).toBe("failed");
    expect(more.getAttribute("aria-label")).toBe("7 more tabs, 1 failed, 1 ended");
    expect(more.getAttribute("data-tooltip")).toBe("7 more tabs, 1 failed, 1 ended");
    act(() => useAppStore.setState({ terminalSpawnErrors: {}, remoteDesktopStates: {} }));
  });

  it("ignores a tab in view: only the hidden ones count", () => {
    act(() => useAppStore.setState({ terminalSpawnErrors: { t0: "Connection refused" } }));
    render(makeTabs(10, 0));
    expect(q("tab-bar-more-state")).toBeNull();
    expect(q("tab-bar-more")!.getAttribute("aria-label")).toBe("7 more tabs");
    // The tab itself shows the mark the button would.
    expect(q("tab-state-dot-t0")?.classList.contains("tab__state-dot--failed")).toBe(true);
  });
});

describe("TabBar tab list, network tool tabs (#7088)", () => {
  afterEach(() => {
    act(() => useNetworkToolRunStates.setState({ states: {} }));
  });

  it("marks a hidden tool tab's row with its run state", async () => {
    const tabs = makeTabs(10, 0);
    for (const i of [7, 8, 9]) {
      tabs[i] = {
        ...tabs[i],
        title: `Ping: db${i}`,
        contentType: "network-diagnostic",
        networkDiagnosticMeta: { tool: "ping" },
      };
    }
    useNetworkToolRunStates.setState({ states: { t7: "running", t8: "failed", t9: "done" } });
    render(tabs);
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const row = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="tab-bar-more-item-${id}"]`)!;
    expect(row("t7").querySelector(".tab__state-dot--connecting")).not.toBeNull();
    expect(row("t7").textContent).toContain("Running");
    expect(row("t8").querySelector(".tab__state-dot--failed")).not.toBeNull();
    expect(row("t8").textContent).toContain("Failed");
    expect(row("t9").querySelector(".tab__state-dot--finished")).not.toBeNull();
    expect(row("t9").textContent).toContain("Done");
  });
});

describe("TabBar tab list, service tabs (#6784)", () => {
  afterEach(() => {
    act(() => useAppStore.setState({ tunnelStates: {}, embeddedServerStates: {} }));
  });

  it("marks a hidden tunnel's or file server's tab with its service's state", async () => {
    const tabs = makeTabs(10, 0);
    tabs[8] = {
      ...tabs[8],
      title: "Shop database",
      contentType: "tunnel-editor",
      tunnelEditorMeta: { tunnelId: "tun" },
    };
    tabs[9] = {
      ...tabs[9],
      title: "Firmware share",
      contentType: "server-editor",
      serverEditorMeta: { serverId: "srv" },
    };
    useAppStore.setState({
      tunnelStates: { tun: { tunnelId: "tun", status: "error" } as TunnelState },
      embeddedServerStates: { srv: { serverId: "srv", status: "running" } as ServerState },
    });
    render(tabs);
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const row = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="tab-bar-more-item-${id}"]`)!;
    // The tunnel's own word, not the terminal's.
    expect(row("t8").querySelector(".tab__state-dot--failed")).not.toBeNull();
    expect(row("t8").textContent).toContain("Error");
    expect(row("t8").textContent).not.toContain(STATUS_LABELS.failed);
    // Running: the dot alone, the word for screen readers.
    expect(row("t9").querySelector(".tab__state-dot--connected")).not.toBeNull();
    expect(row("t9").querySelector(".sr-only")?.textContent).toBe("Running");
  });

  it("gives a stopped service's row no state", async () => {
    const tabs = makeTabs(10, 0);
    tabs[9] = {
      ...tabs[9],
      contentType: "tunnel-editor",
      tunnelEditorMeta: { tunnelId: "tun" },
    };
    useAppStore.setState({
      tunnelStates: { tun: { tunnelId: "tun", status: "disconnected" } as TunnelState },
    });
    render(tabs);
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const row = document.querySelector('[data-testid="tab-bar-more-item-t9"]')!;
    expect(row.querySelector(".tab__state-dot")).toBeNull();
  });
});

describe("TabBar tab list, remote-desktop tabs (#7112)", () => {
  afterEach(() => {
    act(() => useAppStore.setState({ remoteDesktopStates: {} }));
  });

  it("marks a hidden desktop's row with its session state in the shared words", async () => {
    const tabs = makeTabs(10, 0);
    tabs[8] = { ...tabs[8], title: "desk.example", contentType: "remote-desktop" };
    tabs[9] = { ...tabs[9], title: "lab.example", contentType: "remote-desktop" };
    useAppStore.setState({ remoteDesktopStates: { t8: "reconnecting", t9: "serverClosed" } });
    render(tabs);
    const more = q("tab-bar-more")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
    const row = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="tab-bar-more-item-${id}"]`)!;
    expect(row("t8").querySelector(".tab__state-dot--connecting")).not.toBeNull();
    expect(row("t8").textContent).toContain("Reconnecting");
    expect(row("t9").querySelector(".tab__state-dot--disconnected")).not.toBeNull();
    expect(row("t9").textContent).toContain("Session ended");
  });
});
