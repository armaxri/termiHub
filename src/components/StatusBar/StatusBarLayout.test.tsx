/**
 * The status bar's collapse (#6390): with a measured width, items show as
 * icons only lowest priority first, then move into the "+N" popover, and come
 * back when the bar widens. jsdom has no layout, so each fake item states its
 * widths and the bar's width is set by the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { StatusBarLayoutProvider, StatusBarSlot, useStatusBarCollapse } from "./StatusBarLayout";
import {
  StatusBarOverflowButton,
  StatusBarOverflowPanel,
  useOverflowPopover,
} from "./StatusBarOverflow";

interface FakeItem {
  id: string;
  priority: number;
  compactPriority?: number;
  /** Width with the label; the label itself is `labelWidth` of it. */
  width: number;
  labelWidth?: number;
  onClick?: () => void;
  /** Renders nothing, like an indicator with nothing to show. */
  empty?: boolean;
  /** Carries `data-status-warning`, like a schedule that will not run. */
  warning?: boolean;
  /** Listed under this heading in the popover, like a host's metrics (#6415). */
  group?: string;
}

/** Item widths, by element: what `getBoundingClientRect` reports. */
function widthOf(el: Element): number {
  if (el.classList.contains("status-bar__slot")) {
    const item = el.querySelector<HTMLElement>("[data-width]");
    if (!item) return 0;
    const full = Number(item.dataset.width);
    const label = Number(item.dataset.labelWidth ?? 0);
    return el.classList.contains("status-bar__slot--compact") ? full - label : full;
  }
  if (el.classList.contains("status-bar__label")) {
    return Number((el.parentElement as HTMLElement).dataset.labelWidth ?? 0);
  }
  if (el.getAttribute("data-testid") === "status-bar-overflow") return 30;
  return 0;
}

let barWidth = 1000;

function Harness({ items }: { items: FakeItem[] }) {
  const barRef = useRef<HTMLElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const {
    layout,
    hidden,
    overflowListRef,
    overflowAppListRef,
    overflowGroupListRef,
    overflowButtonRef,
    shownInGroup,
  } = useStatusBarCollapse(barRef, centerRef);
  const overflow = useOverflowPopover(hidden.length > 0, overflowButtonRef);
  return (
    <TooltipProvider>
      <footer ref={barRef} data-testid="bar">
        <StatusBarLayoutProvider value={layout}>
          <div className="status-bar__section">
            {items.map((item) => (
              <StatusBarSlot
                key={item.id}
                id={item.id}
                priority={item.priority}
                compactPriority={item.compactPriority}
                group={item.group}
                label={item.id}
              >
                {item.empty ? null : (
                  <button
                    type="button"
                    className="status-bar__item"
                    data-testid={`item-${item.id}`}
                    data-width={item.width}
                    data-label-width={item.labelWidth}
                    data-status-warning={item.warning ? "true" : undefined}
                    onClick={item.onClick}
                  >
                    {item.labelWidth !== undefined ? (
                      <span className="status-bar__label">{item.id} label</span>
                    ) : (
                      item.id
                    )}
                  </button>
                )}
              </StatusBarSlot>
            ))}
            <StatusBarOverflowButton
              hidden={hidden}
              open={overflow.open}
              panelId={overflow.panelId}
              onToggle={overflow.onToggle}
              buttonRef={overflowButtonRef}
            />
          </div>
          <div ref={centerRef} />
          <StatusBarOverflowPanel
            open={overflow.open}
            panelId={overflow.panelId}
            hasItems={hidden.length > 0}
            onClose={overflow.onClose}
            listRef={overflowListRef}
            appListRef={overflowAppListRef}
            groupListRef={overflowGroupListRef}
            hidden={hidden}
            shownInGroup={shownInGroup}
            buttonRef={overflowButtonRef}
          />
        </StatusBarLayoutProvider>
      </footer>
    </TooltipProvider>
  );
}

const ITEMS: FakeItem[] = [
  { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
  { id: "monitoring", priority: 90, compactPriority: 80, width: 300, labelWidth: 50 },
  { id: "schedules", priority: 50, compactPriority: 20, width: 120, labelWidth: 100 },
  { id: "persistent", priority: 45, width: 30 },
];

let ro: ResizeObserverMock;
/** Pending animation frames; {@link resize} runs them. */
let frames: FrameRequestCallback[] = [];
let container: HTMLDivElement;
let root: Root | null = null;

function render(element: ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}

const screen = {
  getByTestId(testId: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (!el) throw new Error(`no ${testId}`);
    return el;
  },
  queryByTestId(testId: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  },
};

function keyDown(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
}

/** The bar is now `width` wide; let the layout run. */
function resize(width: number) {
  barWidth = width;
  ro.resize(width);
  // A layout can change the DOM and ask for another frame: run them all.
  for (let i = 0; i < 10 && frames.length > 0; i++) {
    const pending = frames;
    frames = [];
    act(() => pending.forEach((cb) => cb(0)));
  }
}

function slotOf(testId: string): HTMLElement {
  return screen.getByTestId(testId).closest(".status-bar__slot") as HTMLElement;
}

function isCompact(testId: string): boolean {
  return slotOf(testId).classList.contains("status-bar__slot--compact");
}

function inPopover(testId: string): boolean {
  return slotOf(testId).closest("[data-testid=status-bar-overflow-panel]") !== null;
}

describe("StatusBarLayout (#6390)", () => {
  beforeEach(() => {
    ro = installResizeObserverMock();
    barWidth = 1000;
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      const width = widthOf(this);
      return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: width, width, height: 0 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return this.dataset.testid === "bar" ? barWidth : 0;
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    ro.restore();
  });

  it("shows every item whole when the bar has room", () => {
    render(<Harness items={ITEMS} />);
    resize(1000);
    for (const item of ITEMS) {
      expect(isCompact(`item-${item.id}`)).toBe(false);
      expect(inPopover(`item-${item.id}`)).toBe(false);
    }
    expect(screen.queryByTestId("status-bar-overflow")).toBeNull();
  });

  it("shows the lowest-priority item as its icon first, its label kept for screen readers", () => {
    render(<Harness items={ITEMS} />);
    // 650 wide whole; schedules as its icon saves 100.
    resize(560);
    expect(isCompact("item-schedules")).toBe(true);
    expect(isCompact("item-monitoring")).toBe(false);
    expect(isCompact("item-ssh")).toBe(false);
    expect(screen.getByTestId("item-schedules").textContent).toBe("schedules label");
    expect(screen.queryByTestId("status-bar-overflow")).toBeNull();
  });

  it("moves items into the +N popover, lowest priority first, when icons are not enough", () => {
    render(<Harness items={ITEMS} />);
    // All icons: 30 + 250 + 20 + 30 = 330. At 320 the two lowest go.
    resize(320);
    expect(inPopover("item-persistent")).toBe(true);
    expect(inPopover("item-schedules")).toBe(true);
    expect(inPopover("item-ssh")).toBe(false);
    expect(inPopover("item-monitoring")).toBe(false);
    const button = screen.getByTestId("status-bar-overflow");
    // The bar says what the number counts, like the tab bar's "2 more" (#7484).
    expect(button.textContent).toBe("2 more");
    expect(button.getAttribute("aria-label")).toBe("2 more status items: schedules, persistent");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // In the popover an item is whole, with its label.
    expect(isCompact("item-schedules")).toBe(false);
  });

  it("opens the popover with the hidden items working, and Escape closes it", () => {
    const onClick = vi.fn();
    const items = ITEMS.map((item) => (item.id === "schedules" ? { ...item, onClick } : item));
    render(<Harness items={items} />);
    resize(320);
    const button = screen.getByTestId("status-bar-overflow");
    const panel = screen.getByTestId("status-bar-overflow-panel");
    expect(panel.getAttribute("data-open")).toBe("false");
    act(() => button.click());
    expect(panel.getAttribute("data-open")).toBe("true");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    // Keyboard reachable: focus lands on the first item in it.
    expect(document.activeElement).toBe(screen.getByTestId("item-schedules"));
    act(() => screen.getByTestId("item-schedules").click());
    expect(onClick).toHaveBeenCalledOnce();
    keyDown(screen.getByTestId("item-schedules"), "Escape");
    expect(panel.getAttribute("data-open")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("closes the popover on a click outside it", () => {
    render(<Harness items={ITEMS} />);
    resize(320);
    act(() => screen.getByTestId("status-bar-overflow").click());
    const panel = screen.getByTestId("status-bar-overflow-panel");
    expect(panel.getAttribute("data-open")).toBe("true");
    pointerDown(document.body);
    expect(panel.getAttribute("data-open")).toBe("false");
  });

  it("puts every item back, with its label, when the bar widens again", () => {
    render(<Harness items={ITEMS} />);
    resize(320);
    expect(inPopover("item-schedules")).toBe(true);
    resize(1000);
    for (const item of ITEMS) {
      expect(isCompact(`item-${item.id}`)).toBe(false);
      expect(inPopover(`item-${item.id}`)).toBe(false);
    }
    expect(screen.queryByTestId("status-bar-overflow")).toBeNull();
    // Back in bar order.
    const order = Array.from(screen.getByTestId("bar").querySelectorAll("[data-width]")).map((el) =>
      el.getAttribute("data-testid")
    );
    expect(order).toEqual(ITEMS.map((item) => `item-${item.id}`));
  });

  it("raises an item with a warning above neutral counts, its words kept longer", () => {
    const items: FakeItem[] = [
      { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
      {
        id: "schedules",
        priority: 48,
        compactPriority: 28,
        width: 120,
        labelWidth: 100,
        warning: true,
      },
      { id: "services", priority: 50, compactPriority: 24, width: 100, labelWidth: 80 },
    ];
    render(<Harness items={items} />);
    // 420 whole; at 400 a neutral count shortens first, the warning keeps its words.
    resize(400);
    expect(isCompact("item-services")).toBe(true);
    expect(isCompact("item-schedules")).toBe(false);
    // Narrower: the warning takes its short form (warning icon and badge)…
    resize(250);
    expect(isCompact("item-schedules")).toBe(true);
    expect(inPopover("item-services")).toBe(false);
    // …and services moves into "+N" before the warning does.
    resize(200);
    expect(inPopover("item-services")).toBe(true);
    expect(inPopover("item-schedules")).toBe(false);
  });

  it("flags +N when it holds an item in a warning state", () => {
    const items: FakeItem[] = [
      { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
      { id: "disk", priority: 40, width: 300, warning: true },
      { id: "plain", priority: 30, width: 50 },
    ];
    render(<Harness items={items} />);
    // The plain item leaves first; "+N" holds no warning yet.
    resize(530);
    expect(inPopover("item-plain")).toBe(true);
    expect(screen.getByTestId("status-bar-overflow").getAttribute("data-warning")).toBeNull();
    // The warning stays until just before the session leaves, then "+N" says so.
    resize(250);
    expect(isCompact("item-ssh")).toBe(true);
    expect(inPopover("item-disk")).toBe(true);
    const button = screen.getByTestId("status-bar-overflow");
    expect(button.getAttribute("data-warning")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe(
      "2 more status items (1 needs attention): disk, plain"
    );
  });

  it("does not count an item that renders nothing", () => {
    const items = [...ITEMS, { id: "empty", priority: 1, width: 500, empty: true }];
    render(<Harness items={items} />);
    resize(660);
    expect(screen.queryByTestId("status-bar-overflow")).toBeNull();
    for (const item of ITEMS) expect(isCompact(`item-${item.id}`)).toBe(false);
  });

  it("lists a host's metrics under the host's name, apart from the other items (#6415)", () => {
    const host = "build-server.example.com";
    const items: FakeItem[] = [
      { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
      { id: "cpu", priority: 44, width: 60, group: host },
      { id: "swap", priority: 20, width: 60, group: host },
      { id: "services", priority: 36, width: 60 },
    ];
    render(<Harness items={items} />);
    resize(280);
    for (const id of ["cpu", "swap", "services"]) expect(inPopover(`item-${id}`)).toBe(true);
    const section = screen.getByTestId("status-bar-overflow-host");
    expect(section.getAttribute("role")).toBe("group");
    expect(screen.getByTestId("status-bar-overflow-host-heading").textContent).toContain(host);
    expect(section.contains(screen.getByTestId("item-cpu"))).toBe(true);
    expect(section.contains(screen.getByTestId("item-swap"))).toBe(true);
    expect(section.contains(screen.getByTestId("item-services"))).toBe(false);
    // Nothing of the host hidden: no heading.
    resize(1000);
    expect(screen.getByTestId("status-bar-overflow-host").hidden).toBe(true);
  });

  it("lists the host's metrics still in the bar under its heading, as shown in the bar (#6421)", async () => {
    const host = "build-server.example.com";
    const items: FakeItem[] = [
      { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
      { id: "cpu", priority: 44, width: 60, group: host },
      { id: "swap", priority: 20, width: 60, group: host },
      { id: "services", priority: 36, width: 60 },
    ];
    render(<Harness items={items} />);
    resize(300);
    expect(inPopover("item-cpu")).toBe(false);
    expect(inPopover("item-swap")).toBe(true);
    const section = screen.getByTestId("status-bar-overflow-host");
    const mirrors = section.querySelectorAll<HTMLElement>(
      "[data-testid=status-bar-overflow-shown]"
    );
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0].textContent).toBe("cpu (shown in bar)");
    // A copy, not a second control: it is not counted, focused or clicked.
    expect(mirrors[0].closest(".status-bar__slot")).toBeNull();
    expect(mirrors[0].querySelector("button, [tabindex]")).toBeNull();
    expect(screen.getByTestId("status-bar-overflow").textContent).toBe("2 more");
    // It follows the number in the bar.
    await act(async () => {
      screen.getByTestId("item-cpu").textContent = "cpu 99%";
      await Promise.resolve();
    });
    expect(mirrors[0].textContent).toBe("cpu 99% (shown in bar)");
    // Every metric back in the bar: no heading, no copies.
    resize(1000);
    expect(section.hidden).toBe(true);
    expect(section.querySelectorAll("[data-testid=status-bar-overflow-shown]")).toHaveLength(0);
  });

  it("lists the app's items under an App heading, apart from the host's (#6421)", () => {
    const host = "build-server.example.com";
    const items: FakeItem[] = [
      { id: "ssh", priority: 100, compactPriority: 85, width: 200, labelWidth: 170 },
      { id: "cpu", priority: 44, width: 60, group: host },
      { id: "services", priority: 36, width: 60 },
      { id: "plugins", priority: 34, width: 60 },
    ];
    render(<Harness items={items} />);
    resize(280);
    const app = screen.getByTestId("status-bar-overflow-app-group");
    expect(app.hidden).toBe(false);
    expect(app.getAttribute("role")).toBe("group");
    expect(screen.getByTestId("status-bar-overflow-app-heading").textContent).toBe("App");
    expect(app.contains(screen.getByTestId("item-services"))).toBe(true);
    expect(app.contains(screen.getByTestId("item-plugins"))).toBe(true);
    expect(app.contains(screen.getByTestId("item-cpu"))).toBe(false);
    // Nothing of the app hidden: no App heading.
    resize(1000);
    expect(app.hidden).toBe(true);
  });
});
