/**
 * A window too narrow for the sidebar beside the terminal (#8770): the sidebar
 * opens as a drawer, and the user's `sidebarCollapsed` is never written, so
 * their layout comes back when the window grows.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "./uiChromeSlice";

const updateLayoutConfig = vi.fn();

beforeEach(() => {
  updateLayoutConfig.mockReset();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    sidebarView: "connections",
    sidebarCollapsed: false,
    updateLayoutConfig,
  });
});

const state = () => useAppStore.getState();
/** Every layout write so far: none may carry `sidebarCollapsed`. */
const collapsedWrites = () =>
  updateLayoutConfig.mock.calls.filter(([partial]) => "sidebarCollapsed" in partial);

describe("uiChromeSlice — narrow window drawer (#8770)", () => {
  it("shows the sidebar by its collapsed state in a wide window", () => {
    expect(sidebarShown(state())).toBe(true);
    useAppStore.setState({ sidebarCollapsed: true });
    expect(sidebarShown(state())).toBe(false);
  });

  it("hides the sidebar in a narrow window until its drawer opens", () => {
    state().setSidebarNarrow(true);
    expect(state().sidebarNarrow).toBe(true);
    expect(state().sidebarDrawerOpen).toBe(false);
    expect(sidebarShown(state())).toBe(false);
    expect(state().sidebarCollapsed).toBe(false);
  });

  it("opens a view in the drawer and closes it on the same view, never writing sidebarCollapsed", () => {
    useAppStore.setState({ sidebarCollapsed: true });
    state().setSidebarNarrow(true);

    state().setSidebarView("files");
    expect(state().sidebarDrawerOpen).toBe(true);
    expect(state().sidebarView).toBe("files");
    expect(sidebarShown(state())).toBe(true);

    // Another view switches the open drawer.
    state().setSidebarView("services");
    expect(state().sidebarDrawerOpen).toBe(true);
    expect(state().sidebarView).toBe("services");

    // The same view closes it.
    state().setSidebarView("services");
    expect(state().sidebarDrawerOpen).toBe(false);

    expect(state().sidebarCollapsed).toBe(true);
    expect(collapsedWrites()).toEqual([]);
    // The view is remembered for the wide window.
    expect(updateLayoutConfig).toHaveBeenCalledWith({ sidebarView: "services" });
  });

  it("toggleSidebar opens and closes the drawer without writing the layout", () => {
    state().setSidebarNarrow(true);
    state().toggleSidebar();
    expect(state().sidebarDrawerOpen).toBe(true);
    state().toggleSidebar();
    expect(state().sidebarDrawerOpen).toBe(false);
    expect(state().sidebarCollapsed).toBe(false);
    expect(updateLayoutConfig).not.toHaveBeenCalled();
  });

  it("closeSidebarDrawer closes it", () => {
    state().setSidebarNarrow(true);
    state().setSidebarView("files");
    state().closeSidebarDrawer();
    expect(state().sidebarDrawerOpen).toBe(false);
  });

  it("a window grown wide again closes the drawer and brings the user's layout back", () => {
    useAppStore.setState({ sidebarCollapsed: false });
    state().setSidebarNarrow(true);
    state().setSidebarView("files");
    state().setSidebarNarrow(false);
    expect(state().sidebarDrawerOpen).toBe(false);
    expect(state().sidebarCollapsed).toBe(false);
    expect(sidebarShown(state())).toBe(true);
    expect(collapsedWrites()).toEqual([]);
  });

  it("hiding the view the drawer shows closes the drawer", () => {
    state().setSidebarNarrow(true);
    state().setSidebarView("files");
    // toggleActivityBarView persists through the layout write path itself.
    useAppStore.setState({ updateSettingsWith: vi.fn(() => Promise.resolve()) } as never);
    state().toggleActivityBarView("files");
    expect(state().sidebarDrawerOpen).toBe(false);
  });
});
