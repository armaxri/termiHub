/**
 * The active pane of a split and evening out panels (#7062): with several panes
 * the active one carries the framed/tinted class; a divider double-click evens
 * out its two neighbours and the "Even out panels" event evens a whole split,
 * both persisted through `setPanelSizes`.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import App from "@/App";
import { EVEN_OUT_PANELS_EVENT, RESIZE_PANEL_EVENT } from "./evenPanels";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/components/Settings/SettingsPanel", () => ({
  SettingsPanel: () => <div data-testid="settings-panel-stub" />,
}));

function leaf(id: string): LeafPanel {
  const tabId = `${id}-tab`;
  return {
    type: "leaf",
    id,
    tabs: [
      {
        id: tabId,
        sessionId: null,
        title: "Settings",
        connectionType: "local",
        contentType: "settings",
        config: { type: "local", config: { shell: "zsh" } },
        panelId: id,
        isActive: true,
      },
    ],
    activeTabId: tabId,
  };
}

/** A three-way split side by side, uneven: 20 / 60 / 20. */
function threeWay(): PanelNode {
  return {
    type: "split",
    id: "split-root",
    direction: "horizontal",
    sizes: [20, 60, 20],
    children: [leaf("p1"), leaf("p2"), leaf("p3")],
  };
}

describe("split active pane and evening out (#7062)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let setPanelSizes: ReturnType<typeof vi.fn<(splitId: string, sizes: number[]) => void>>;

  beforeEach(() => {
    // jsdom lays nothing out; give every element a desktop-sized box so the
    // split groups compute a layout (the pixel minimum needs a real size).
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setPanelSizes = vi.fn<(splitId: string, sizes: number[]) => void>();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      loadFromBackend: async () => {},
      setPanelSizes,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(tree: PanelNode, activePanelId: string): Promise<void> {
    seedLayoutState({ rootPanel: tree, activePanelId });
    await act(async () => {
      root.render(<App />);
    });
  }

  const pane = (id: string) =>
    container.querySelector<HTMLElement>(`[data-testid="panel-content-${id}"]`)!;

  it("marks only the active pane of several", async () => {
    await render(threeWay(), "p2");
    expect(pane("p2").classList.contains("split-view__panel-content--active")).toBe(true);
    expect(pane("p1").classList.contains("split-view__panel-content--active")).toBe(false);
    expect(pane("p3").classList.contains("split-view__panel-content--active")).toBe(false);
  });

  it("does not mark a lone pane", async () => {
    await render(leaf("solo"), "solo");
    expect(pane("solo").classList.contains("split-view__panel-content--active")).toBe(false);
  });

  it("evens out a divider's two neighbours on double-click", async () => {
    await render(threeWay(), "p1");
    const handle = container.querySelector<HTMLElement>(
      '[data-testid="split-view-resize-handle-p2"]'
    )!;
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(setPanelSizes).toHaveBeenCalledTimes(1);
    const [splitId, sizes] = setPanelSizes.mock.calls[0] as [string, number[]];
    expect(splitId).toBe("split-root");
    expect(sizes[0]).toBeCloseTo(40, 1);
    expect(sizes[1]).toBeCloseTo(40, 1);
    expect(sizes[2]).toBeCloseTo(20, 1);
  });

  it("evens out a whole split on the even-out event naming it", async () => {
    await render(threeWay(), "p1");
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(EVEN_OUT_PANELS_EVENT, { detail: { splitIds: ["other"] } })
      );
    });
    expect(setPanelSizes).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(EVEN_OUT_PANELS_EVENT, { detail: { splitIds: ["split-root"] } })
      );
    });
    expect(setPanelSizes).toHaveBeenCalledTimes(1);
    const sizes = setPanelSizes.mock.calls[0][1] as number[];
    for (const s of sizes) expect(s).toBeCloseTo(100 / 3, 1);
  });

  /** p1 | (p2 over p3): a row whose second child is a stacked column. */
  function nested(): PanelNode {
    return {
      type: "split",
      id: "split-row",
      direction: "horizontal",
      sizes: [50, 50],
      children: [
        leaf("p1"),
        {
          type: "split",
          id: "split-col",
          direction: "vertical",
          sizes: [50, 50],
          children: [leaf("p2"), leaf("p3")],
        },
      ],
    };
  }

  const resizeEvent = (splitId: string, childId: string, grow: boolean) =>
    act(async () => {
      window.dispatchEvent(
        new CustomEvent(RESIZE_PANEL_EVENT, { detail: { splitId, childId, grow } })
      );
    });

  it("grows only the named split's child by one 24 px step (#8865)", async () => {
    await render(nested(), "p2");
    await resizeEvent("split-col", "p2", true);
    expect(setPanelSizes).toHaveBeenCalledTimes(1);
    const [splitId, sizes] = setPanelSizes.mock.calls[0] as [string, number[]];
    expect(splitId).toBe("split-col");
    // 24 px of an 800 px tall group is 3 %.
    expect(sizes[0]).toBeCloseTo(53, 1);
    expect(sizes[1]).toBeCloseTo(47, 1);
  });

  it("shrinks along the width through the outer split (#8865)", async () => {
    await render(nested(), "p2");
    await resizeEvent("split-row", "split-col", false);
    expect(setPanelSizes).toHaveBeenCalledTimes(1);
    const [splitId, sizes] = setPanelSizes.mock.calls[0] as [string, number[]];
    expect(splitId).toBe("split-row");
    // 24 px of a 1200 px wide group is 2 %; the last child gives to the one before.
    expect(sizes[0]).toBeCloseTo(52, 1);
    expect(sizes[1]).toBeCloseTo(48, 1);
  });

  it("stops at the panel floor (#8865)", async () => {
    // 160 px of 1200 px is 13.3 %: p1 at 14 % shrinks once, to the floor.
    const tree = threeWay() as Extract<PanelNode, { type: "split" }>;
    tree.sizes = [14, 66, 20];
    await render(tree, "p1");
    await resizeEvent("split-root", "p1", false);
    expect(setPanelSizes).toHaveBeenCalledTimes(1);
    const sizes = setPanelSizes.mock.calls[0][1] as number[];
    expect(sizes[0]).toBeCloseTo((160 / 1200) * 100, 1);
    setPanelSizes.mockClear();
    await resizeEvent("split-root", "p1", false);
    expect(setPanelSizes).not.toHaveBeenCalled();
  });
});
