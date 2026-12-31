/**
 * #9947: the layout designer arranges and repairs a layout in place. A tab
 * moves with the shared move keys on its handle (across panels at a panel's
 * end) and by drag; a tab whose connection was deleted says so under it with
 * "Pick another connection…", which swaps its connection; an empty panel
 * offers an Add connection button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { reorderKeyShortcuts } from "@/hooks/useListReorder";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceLayoutNode, WorkspaceTabDef } from "@/types/workspace";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";
import { LayoutDesigner } from "./LayoutDesigner";
import { layoutTabDrop, LAYOUT_PANEL_DROP_TYPE, LAYOUT_TAB_DRAG_TYPE } from "./layoutTabDrag";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

setupSettingsRegion();

const NEW_DB = {
  id: "Work/New db",
  name: "New db",
  folderId: null,
  config: { type: "ssh", config: { host: "db", port: 22, username: "me" } },
} as unknown as SavedConnection;

function leaf(...tabs: WorkspaceTabDef[]): WorkspaceLayoutNode {
  return { type: "leaf", tabs };
}

function hsplit(...children: WorkspaceLayoutNode[]): WorkspaceLayoutNode {
  return { type: "split", direction: "horizontal", children };
}

const titled = (title: string): WorkspaceTabDef => ({
  inlineConfig: { type: "local", config: {} },
  title,
});

let container: HTMLDivElement;
let root: Root;
let latest: WorkspaceLayoutNode;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const titles = () =>
  getWorkspaceLeaves(latest).map((l) => l.tabs.map((t) => t.title ?? t.connectionRef));

/** The designer with its layout in state, as the editor holds it. */
function Harness({ initial }: { initial: WorkspaceLayoutNode }) {
  const [layout, setLayout] = useState(initial);
  return (
    <LayoutDesigner
      layout={layout}
      onChange={(next) => {
        latest = next;
        setLayout(next);
      }}
    />
  );
}

function render(layout: WorkspaceLayoutNode) {
  latest = layout;
  act(() => root.render(withTooltip(<Harness initial={layout} />)));
}

function moveKey(el: HTMLElement, key: "ArrowUp" | "ArrowDown") {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
  });
}

describe("LayoutDesigner arranging and repairing (#9947)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setConnectionsViewForTest({ folders: [], connections: [NEW_DB] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setConnectionsViewForTest({ folders: [], connections: [] });
    vi.useRealTimers();
  });

  describe("move keys on a tab's handle", () => {
    it("names the shared move keys and the tab it moves", () => {
      render(leaf(titled("api"), titled("web")));
      const grip = q("layout-tab-0-0-grip")!;
      expect(grip.tagName).toBe("BUTTON");
      expect(grip.getAttribute("aria-keyshortcuts")).toBe(reorderKeyShortcuts());
      expect(grip.getAttribute("aria-label")).toBe("Move api");
    });

    it("moves the tab one place down and up in its panel, keeping focus on it", () => {
      render(leaf(titled("api"), titled("web"), titled("db")));
      act(() => q("layout-tab-0-0-grip")!.focus());
      moveKey(q("layout-tab-0-0-grip")!, "ArrowDown");
      expect(titles()).toEqual([["web", "api", "db"]]);
      expect(document.activeElement).toBe(q("layout-tab-0-1-grip"));
      moveKey(q("layout-tab-0-1-grip")!, "ArrowUp");
      expect(titles()).toEqual([["api", "web", "db"]]);
      expect(document.activeElement).toBe(q("layout-tab-0-0-grip"));
    });

    it("moves the last tab of a panel to the start of the next panel", () => {
      render(hsplit(leaf(titled("api"), titled("web")), leaf(titled("db"))));
      moveKey(q("layout-tab-0-1-grip")!, "ArrowDown");
      expect(titles()).toEqual([["api"], ["web", "db"]]);
      expect(document.activeElement).toBe(q("layout-tab-1-0-grip"));
    });

    it("moves into an empty panel and back", () => {
      render(hsplit(leaf(titled("api")), leaf()));
      moveKey(q("layout-tab-0-0-grip")!, "ArrowDown");
      expect(titles()).toEqual([[], ["api"]]);
      moveKey(q("layout-tab-1-0-grip")!, "ArrowUp");
      expect(titles()).toEqual([["api"], []]);
    });

    it("does nothing at the very first place", () => {
      render(leaf(titled("api"), titled("web")));
      const before = latest;
      moveKey(q("layout-tab-0-0-grip")!, "ArrowUp");
      expect(latest).toBe(before);
    });
  });

  describe("drops", () => {
    const layout = hsplit(leaf(titled("a"), titled("b")), leaf(titled("c")));
    const tabData = (l: number, t: number) => ({ type: LAYOUT_TAB_DRAG_TYPE, leaf: l, tab: t });

    it("puts a tab dropped on another tab in its place", () => {
      expect(layoutTabDrop(layout, tabData(0, 0), tabData(0, 1))).toEqual({
        from: { leaf: 0, tab: 0 },
        to: { leaf: 0, tab: 1 },
      });
      expect(layoutTabDrop(layout, tabData(0, 1), tabData(1, 0))).toEqual({
        from: { leaf: 0, tab: 1 },
        to: { leaf: 1, tab: 0 },
      });
    });

    it("puts a tab dropped on a panel last in it", () => {
      const panel = { type: LAYOUT_PANEL_DROP_TYPE, leaf: 1 };
      expect(layoutTabDrop(layout, tabData(0, 0), panel)).toEqual({
        from: { leaf: 0, tab: 0 },
        to: { leaf: 1, tab: 1 },
      });
      const own = { type: LAYOUT_PANEL_DROP_TYPE, leaf: 0 };
      expect(layoutTabDrop(layout, tabData(0, 0), own)).toEqual({
        from: { leaf: 0, tab: 0 },
        to: { leaf: 0, tab: 1 },
      });
    });

    it("ignores other drags and drops on itself", () => {
      expect(layoutTabDrop(layout, tabData(0, 0), tabData(0, 0))).toBeNull();
      expect(layoutTabDrop(layout, { type: "other" }, tabData(0, 0))).toBeNull();
      expect(layoutTabDrop(layout, tabData(0, 0), undefined)).toBeNull();
    });
  });

  describe("a tab whose connection was deleted", () => {
    const gone: WorkspaceTabDef = {
      connectionRef: "Gone/old db",
      title: "old db",
      color: "#00ff00",
    };

    it("says why under it, without hovering", () => {
      render(leaf(gone));
      const reason = q("layout-tab-0-0-reason")!;
      expect(reason.textContent).toContain("Connection “old db” was deleted. This tab won't open.");
      expect(reason.getAttribute("aria-hidden")).toBeNull();
    });

    it("offers Pick another connection…, which swaps its connection and keeps its title", () => {
      render(leaf(gone));
      const pick = q("layout-tab-0-0-pick")!;
      expect(pick.textContent).toBe("Pick another connection…");
      act(() => pick.click());
      expect(document.querySelector('[data-testid="connection-picker"]')).not.toBeNull();
      act(() =>
        document
          .querySelector<HTMLElement>('[data-testid="connection-picker-item-Work/New db"]')!
          .click()
      );
      expect(document.querySelector('[data-testid="connection-picker"]')).toBeNull();
      expect(getWorkspaceLeaves(latest)[0].tabs).toEqual([
        { connectionRef: "Work/New db", title: "old db", color: "#00ff00" },
      ]);
      expect(q("layout-tab-0-0-reason")).toBeNull();
    });

    it("says nothing under a tab whose connection is there", () => {
      render(leaf({ connectionRef: "Work/New db" }));
      expect(q("layout-tab-0-0-reason")).toBeNull();
    });
  });

  describe("an empty panel", () => {
    it("offers an Add connection button that opens the picker for that panel", () => {
      render(hsplit(leaf(titled("api")), leaf()));
      const add = q("layout-leaf-empty-add-1")!;
      expect(add.tagName).toBe("BUTTON");
      expect(add.textContent).toContain("Add connection");
      expect(q("layout-leaf-empty")?.textContent).not.toContain("Click +");
      act(() => add.click());
      act(() =>
        document.querySelector<HTMLElement>('[data-testid="connection-picker-inline"]')!.click()
      );
      expect(getWorkspaceLeaves(latest)[1].tabs).toHaveLength(1);
    });
  });
});
