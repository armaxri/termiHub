/**
 * Split panes say which pane and which session they are (#6594): each pane of
 * a split is a named group, each pane's tab list is named for its pane, every
 * session tab controls a tabpanel named after it, and the resize handles are
 * named. A single pane stays as quiet as before.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { checkA11y } from "@/test/axe";
import { accessibleName, getByRole, queryAllByRole } from "@/test/accessibleRoles";
import type { LeafPanel, PanelNode, SplitContainer, TerminalTab } from "@/types/terminal";
import { expectPointerDraggable } from "@/test/dragDescription";
import App from "@/App";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

// Settings tabs need no session; the lazy surface is stubbed (see #5358).
vi.mock("@/components/Settings/SettingsPanel", () => ({
  SettingsPanel: () => <div data-testid="settings-panel-stub" />,
}));

function settingsTab(id: string, panelId: string, title: string, isActive: boolean): TerminalTab {
  return {
    id,
    sessionId: null,
    title,
    connectionType: "local",
    contentType: "settings",
    config: { type: "local", config: { shell: "zsh" } },
    panelId,
    isActive,
  };
}

function leaf(id: string, titles: string[]): LeafPanel {
  const tabs = titles.map((title, i) => settingsTab(`${id}-tab${i}`, id, title, i === 0));
  return { type: "leaf", id, tabs, activeTabId: tabs[0].id };
}

/** Pane 1 beside a vertical split of panes 2 and 3. */
function threePanes(): SplitContainer {
  return {
    type: "split",
    id: "split-root",
    direction: "horizontal",
    children: [
      leaf("pane-a", ["prod-db", "staging"]),
      {
        type: "split",
        id: "split-inner",
        direction: "vertical",
        children: [leaf("pane-b", ["build"]), leaf("pane-c", ["logs"])],
      },
    ],
  };
}

describe("split panes are named (#6594)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      loadFromBackend: async () => {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderLayout(rootPanel: PanelNode, activePanelId: string) {
    seedLayoutState({ rootPanel, activePanelId });
    await act(async () => {
      root.render(<App />);
    });
  }

  function groupsArea(): HTMLElement {
    return container.querySelector<HTMLElement>(".split-view-group--active")!;
  }

  it("names each pane of a split and marks the active one", async () => {
    await renderLayout(threePanes(), "pane-b");
    const area = groupsArea();
    const panes = ["Pane 1 of 3", "Pane 2 of 3", "Pane 3 of 3"].map((name) =>
      getByRole("group", name, area)
    );
    expect(panes[0].getAttribute("data-testid")).toBe("panel-content-pane-a");
    expect(panes[1].getAttribute("data-testid")).toBe("panel-content-pane-b");
    expect(panes[2].getAttribute("data-testid")).toBe("panel-content-pane-c");
    expect(panes.map((p) => p.getAttribute("aria-current"))).toEqual([null, "true", null]);
  });

  it("names each pane's tab list after its pane", async () => {
    await renderLayout(threePanes(), "pane-a");
    const names = queryAllByRole("tablist", undefined, groupsArea()).map(accessibleName);
    expect(names).toEqual(["Sessions in pane 1", "Sessions in pane 2", "Sessions in pane 3"]);
  });

  it("links every session tab to a tabpanel named after it", async () => {
    await renderLayout(threePanes(), "pane-a");
    const area = groupsArea();
    const tabs = queryAllByRole("tab", undefined, area);
    expect(tabs.map(accessibleName)).toEqual(["prod-db", "staging", "build", "logs"]);
    for (const tab of tabs) {
      const panelId = tab.getAttribute("aria-controls");
      expect(panelId).toBeTruthy();
      const panel = document.getElementById(panelId!);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
      expect(accessibleName(panel!)).toBe(accessibleName(tab));
    }
    // The tab's content sits inside its panel.
    const panel = document.getElementById(tabs[0].getAttribute("aria-controls")!)!;
    expect(panel.querySelector('[data-testid="settings-panel-stub"]')).not.toBeNull();
  });

  it("describes a tab by its menu, not by a space-bar drag (#8589)", async () => {
    // Tabs drag by pointer only and Space activates a tab, so the description
    // names the tab menu and the tab keeps announcing itself as a tab.
    await renderLayout(threePanes(), "pane-a");
    const tabs = queryAllByRole("tab", undefined, groupsArea());
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) expectPointerDraggable(tab);
    expect(document.body.textContent).not.toMatch(/press the space bar/i);
  });

  it("names the resize handles", async () => {
    await renderLayout(threePanes(), "pane-a");
    const names = queryAllByRole("separator", undefined, groupsArea()).map(accessibleName);
    // Pane 1 sits beside a nested split, so its handle cannot name one pane.
    expect(names.sort()).toEqual(["Resize pane 2 and pane 3", "Resize panes"]);
  });

  it("has no axe violations with three panes", async () => {
    await renderLayout(threePanes(), "pane-a");
    expect(await checkA11y(groupsArea())).toHaveNoViolations();
  });

  it("keeps a single pane silent", async () => {
    await renderLayout(leaf("solo", ["prod-db"]), "solo");
    const area = groupsArea();
    expect(queryAllByRole("group", /^Pane /, area)).toHaveLength(0);
    const pane = area.querySelector('[data-testid="panel-content-solo"]')!;
    expect(pane.getAttribute("role")).toBe("presentation");
    expect(pane.hasAttribute("aria-label")).toBe(false);
    expect(pane.hasAttribute("aria-current")).toBe(false);
    expect(accessibleName(getByRole("tablist", undefined, area))).toBe("Open sessions");
    expect(await checkA11y(area)).toHaveNoViolations();
  });
});
