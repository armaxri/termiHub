/**
 * Showing one plugin (#9843): the Plugins view shows, the plugin is selected
 * (its detail panel opens) and its row takes focus once it renders, as
 * `showRemoteAgent` reveals an agent's row.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { showPlugin } from "./showPlugin";

let list: HTMLDivElement;

function addRow(id: string): HTMLElement {
  const row = document.createElement("div");
  row.setAttribute("role", "treeitem");
  row.tabIndex = -1;
  row.dataset.testid = `plugin-row-${id}`;
  list.appendChild(row);
  return row;
}

async function frames(n = 3) {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
}

describe("showPlugin (#9843)", () => {
  const selectPlugin = vi.fn();

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ selectPlugin });
    selectPlugin.mockClear();
    list = document.createElement("div");
    list.dataset.testid = "plugin-rows";
    document.body.appendChild(list);
  });

  afterEach(() => list.remove());

  it("shows the Plugins view, selects the plugin and focuses its row", async () => {
    useAppStore.setState({ sidebarView: "connections" });
    addRow("a");
    const row = addRow("b");
    showPlugin("b");
    expect(useAppStore.getState().sidebarView).toBe("plugins");
    expect(selectPlugin).toHaveBeenCalledWith("b");
    await frames();
    expect(document.activeElement).toBe(row);
  });

  it("waits for the row to render", async () => {
    useAppStore.setState({ sidebarView: "plugins", sidebarCollapsed: false });
    showPlugin("late");
    await frames(1);
    const row = addRow("late");
    await frames();
    expect(document.activeElement).toBe(row);
  });
});
