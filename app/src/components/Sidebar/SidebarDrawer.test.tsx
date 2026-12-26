/**
 * The sidebar as a drawer over the terminal in a narrow window (#8770): an
 * activity-bar item opens it and moves focus in, the same item, Escape or a
 * click outside closes it, Escape hands focus back to the item, and the user's
 * `sidebarCollapsed` is never written. Like any overlay it also closes when
 * focus leaves it or a tab opens from it, but not for its own menus (#9024).
 *
 * The real activity bar drives a stand-in sidebar (the views' content is not
 * what is tested here) inside an `.app` root beside a stand-in terminal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "@/components/ActivityBar/ActivityBar";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { SidebarDrawer } from "./SidebarDrawer";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));

vi.mock("./Sidebar", async () => {
  const { useAppStore: store } = await import("@/store/appStore");
  const { sidebarShown: shown } = await import("@/store/slices/uiChromeSlice");
  return {
    Sidebar: ({ width }: { width?: number }) => {
      const view = store((s) => s.sidebarView);
      const visible = store((s) => shown(s));
      if (!visible) return null;
      return (
        <aside className="sidebar" data-testid="sidebar" data-view={view} style={{ width }}>
          <input aria-label={`${view} filter`} data-testid="sidebar-filter" />
          <button
            type="button"
            data-testid="sidebar-row"
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // A connection row: opens a tab and hands focus to its terminal.
              store.getState().addTab("Local", "local");
              document.querySelector<HTMLElement>("[data-testid='terminal']")?.focus();
            }}
          >
            Local
          </button>
        </aside>
      );
    },
  };
});

const updateLayoutConfig = vi.fn();
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  updateLayoutConfig.mockReset();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    sidebarView: "connections",
    sidebarCollapsed: false,
    sidebarNarrow: true,
    updateLayoutConfig,
  });
  container = document.createElement("div");
  container.className = "app";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      withTooltip(
        <div className="app__main">
          <ActivityBar />
          <SidebarDrawer side="left" width={200} />
          <main className="terminal-view">
            <textarea data-testid="terminal" />
          </main>
        </div>
      )
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const drawer = () => byTestId("sidebar-drawer");
const item = (id: string) => byTestId(`activity-bar-${id}`)!;

/** Let the post-render focus step (one animation frame or a few) run. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
}

function click(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el.click();
  });
}

function pressEscape() {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
  });
}

/** No write so far carried the user's collapsed state. */
function expectCollapsedNeverWritten() {
  expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  for (const [partial] of updateLayoutConfig.mock.calls)
    expect(partial).not.toHaveProperty("sidebarCollapsed");
}

describe("SidebarDrawer (#8770)", () => {
  it("is closed by default: no sidebar takes the terminal's width", () => {
    expect(byTestId("sidebar-drawer-anchor")).not.toBeNull();
    expect(drawer()).toBeNull();
    expect(byTestId("sidebar")).toBeNull();
    expect(item("connections").getAttribute("aria-current")).toBeNull();
  });

  it("opens the clicked view over the terminal and moves focus into it", async () => {
    click(item("file-browser"));
    await settle();
    expect(drawer()).not.toBeNull();
    expect(byTestId("sidebar")!.getAttribute("data-view")).toBe("files");
    expect(drawer()!.contains(document.activeElement)).toBe(true);
    expect(item("file-browser").getAttribute("aria-current")).toBe("page");
    expectCollapsedNeverWritten();
  });

  it("closes on Escape and returns focus to the item that opened it", async () => {
    click(item("file-browser"));
    await settle();
    pressEscape();
    expect(drawer()).toBeNull();
    expect(document.activeElement).toBe(item("file-browser"));
    expectCollapsedNeverWritten();
  });

  it("closes when the same item is clicked again", async () => {
    click(item("file-browser"));
    await settle();
    click(item("file-browser"));
    expect(drawer()).toBeNull();
    expectCollapsedNeverWritten();
  });

  it("switches the view when another item is clicked", async () => {
    click(item("file-browser"));
    await settle();
    click(item("connections"));
    expect(drawer()).not.toBeNull();
    expect(byTestId("sidebar")!.getAttribute("data-view")).toBe("connections");
  });

  it("closes on a click outside it, leaving focus where the click went", async () => {
    click(item("file-browser"));
    await settle();
    const terminal = byTestId("terminal")!;
    act(() => {
      terminal.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      terminal.focus();
    });
    expect(drawer()).toBeNull();
    expect(document.activeElement).toBe(terminal);
    expectCollapsedNeverWritten();
  });

  it("stays open on a click inside it", async () => {
    click(item("file-browser"));
    await settle();
    click(byTestId("sidebar-filter")!);
    expect(drawer()).not.toBeNull();
  });

  it("keeps the user's collapsed sidebar collapsed through open and close", async () => {
    act(() => useAppStore.setState({ sidebarCollapsed: true }));
    click(item("services"));
    await settle();
    expect(drawer()).not.toBeNull();
    pressEscape();
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);
    // Wide again, the sidebar is back as the user left it: collapsed.
    act(() => useAppStore.getState().setSidebarNarrow(false));
    expect(sidebarShown(useAppStore.getState())).toBe(false);
  });

  it("closes on an Escape a showing tooltip marked handled, not on one a control took", async () => {
    click(item("file-browser"));
    await settle();
    const filter = byTestId("sidebar-filter")!;
    const consume = (e: KeyboardEvent) => e.preventDefault();
    filter.addEventListener("keydown", consume);
    // A control that takes Escape for itself (an inline rename) keeps the drawer.
    pressEscape();
    expect(drawer()).not.toBeNull();
    // The same Escape taken only by a tooltip on the focused control closes it.
    const tip = document.createElement("span");
    tip.setAttribute("role", "tooltip");
    document.body.appendChild(tip);
    pressEscape();
    tip.remove();
    filter.removeEventListener("keydown", consume);
    expect(drawer()).toBeNull();
  });
});

describe("SidebarDrawer closes when focus leaves it (#9024)", () => {
  /** Open the connections drawer with focus inside it. */
  async function openDrawer() {
    click(item("connections"));
    await settle();
    expect(drawer()).not.toBeNull();
  }

  it("closes when Enter on a connection row opens its terminal", async () => {
    await openDrawer();
    const row = byTestId("sidebar-row")!;
    act(() => row.focus());
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(drawer()).toBeNull();
    expect(document.activeElement).toBe(byTestId("terminal"));
    expectCollapsedNeverWritten();
  });

  it("closes when a tab opens from it even before focus moves", async () => {
    await openDrawer();
    act(() => {
      useAppStore.getState().addTab("Local", "local");
    });
    expect(drawer()).toBeNull();
  });

  it("closes when F6 moves focus out to the terminal area", async () => {
    await openDrawer();
    act(() => {
      cycleLandmarkFocus(1);
    });
    expect(drawer()).toBeNull();
    expect(byTestId("terminal")!.closest("main")!.contains(document.activeElement)).toBe(true);
  });

  it("closes when Tab moves focus out to the terminal", async () => {
    await openDrawer();
    const terminal = byTestId("terminal")!;
    // Tab's default action: the browser moves focus to the next control.
    act(() => terminal.focus());
    expect(drawer()).toBeNull();
    expect(document.activeElement).toBe(terminal);
  });

  it("stays open while focus is in a menu it opened, portaled outside the app", async () => {
    await openDrawer();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const menuItem = document.createElement("div");
    menuItem.setAttribute("role", "menuitem");
    menuItem.tabIndex = -1;
    menu.appendChild(menuItem);
    document.body.appendChild(menu);
    act(() => menuItem.focus());
    expect(drawer()).not.toBeNull();
    // The menu closing hands focus back into the drawer: still open.
    act(() => byTestId("sidebar-row")!.focus());
    menu.remove();
    expect(drawer()).not.toBeNull();
  });

  it("stays open when focus moves within it", async () => {
    await openDrawer();
    act(() => byTestId("sidebar-row")!.focus());
    act(() => byTestId("sidebar-filter")!.focus());
    expect(drawer()).not.toBeNull();
  });
});
