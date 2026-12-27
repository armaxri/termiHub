/**
 * Favorite connections (#7230): the pinned Favorites group at the top of the
 * connection sidebar lists the starred connections, only while one is
 * starred; it collapses; the row star stars and unstars.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import { checkA11y } from "@/test/axe";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

function makeConnection(overrides: Partial<SavedConnection> = {}): SavedConnection {
  const id = overrides.id ?? "conn-1";
  return {
    id,
    name: overrides.name ?? `Connection ${id}`,
    folderId: null,
    config: { type: "local", config: {} } as SavedConnection["config"],
    ...overrides,
  };
}

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — Favorites group (#7230)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  async function render() {
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });
    await flushAsync();
  }

  it("is not shown while nothing is starred", async () => {
    seedConnectionsRegion({ connections: [makeConnection({ id: "a", name: "alpha" })] });
    await render();
    expect(q("favorites-group")).toBeNull();
  });

  it("lists the starred connections above the tree, in tree order", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "a", name: "alpha", favorite: true }),
        makeConnection({ id: "b", name: "beta" }),
        makeConnection({ id: "c", name: "gamma", favorite: true }),
      ],
    });
    await render();
    const group = q("favorites-group")!;
    expect(group).not.toBeNull();
    const rows = [...group.querySelectorAll('[role="treeitem"]')].map((r) => r.textContent);
    expect(rows).toEqual(["alpha", "gamma"]);
    // Pinned above the Saved group.
    const saved = q("connection-list-group-connections")!;
    expect(group.compareDocumentPosition(saved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The starred connection is still in the tree too.
    expect(q("connection-item-a")).not.toBeNull();
  });

  it("collapses and expands from its header", async () => {
    seedConnectionsRegion({ connections: [makeConnection({ id: "a", favorite: true })] });
    await render();
    const toggle = q("favorites-group-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(q("favorite-item-saved:a")).toBeNull();
    act(() => toggle.click());
    expect(q("favorite-item-saved:a")).not.toBeNull();
  });

  it("is hidden while the filter has a query", async () => {
    seedConnectionsRegion({ connections: [makeConnection({ id: "a", favorite: true })] });
    await render();
    const input = q("connection-filter-input") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "Conn");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushAsync();
    expect(q("favorites-group")).toBeNull();
  });

  it("stars a connection from its row and unstars it from the group", async () => {
    const updateConnection = vi.fn(() => Promise.resolve("a"));
    useAppStore.setState({ updateConnection } as never);
    seedConnectionsRegion({
      connections: [makeConnection({ id: "a" }), makeConnection({ id: "b", favorite: true })],
    });
    await render();

    const star = q("connection-favorite-a")!;
    expect(star.getAttribute("aria-label")).toBe("Add to favorites");
    expect(star.getAttribute("aria-pressed")).toBe("false");
    await act(async () => star.click());
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", favorite: true })
    );

    expect(q("connection-favorite-b")!.getAttribute("aria-label")).toBe("Remove from favorites");
    await act(async () => q("favorite-unstar-saved:b")!.click());
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: "b", favorite: false })
    );
  });

  it("keeps each star beside its row button, never inside it", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "a" }), makeConnection({ id: "b", favorite: true })],
    });
    await render();

    // A button may not hold another: the star is the row button's sibling.
    for (const id of [
      "connection-favorite-a",
      "connection-favorite-b",
      "favorite-unstar-saved:b",
    ]) {
      const star = q(id)!;
      expect(star.parentElement!.closest("button")).toBeNull();
      expect(star.closest(".connection-tree__item-row")).not.toBeNull();
    }
  });

  it("passes axe with a favorite: the stars are pointer-only beside the tree items (#9354)", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "a" }), makeConnection({ id: "b", favorite: true })],
    });
    await render();
    for (const id of [
      "connection-favorite-a",
      "connection-favorite-b",
      "favorite-unstar-saved:b",
    ]) {
      expect(q(id)!.getAttribute("aria-hidden")).toBe("true");
      expect(q(id)!.tabIndex).toBe(-1);
    }
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it("connects on Enter and unstars on Delete from the keyboard", async () => {
    const updateConnection = vi.fn(() => Promise.resolve("b"));
    useAppStore.setState({ updateConnection } as never);
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "a", name: "alpha", favorite: true }),
        makeConnection({ id: "b", name: "beta", favorite: true }),
      ],
    });
    await render();
    const first = q("favorite-item-saved:a")!;
    const second = q("favorite-item-saved:b")!;
    expect(first.tabIndex).toBe(0);
    expect(second.tabIndex).toBe(-1);

    act(() => {
      first.focus();
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).toBe(second);
    expect(second.tabIndex).toBe(0);

    await act(async () => {
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: "b", favorite: false })
    );
  });
});

describe("ConnectionList — favorites of a multi-selection (#7307)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const updateConnection = vi.fn(() => Promise.resolve("x"));

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    updateConnection.mockClear();
    useAppStore.setState({ updateConnection } as never);
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  async function render(connections: SavedConnection[]) {
    seedConnectionsRegion({ connections });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });
    await flushAsync();
  }

  function click(id: string, mods: MouseEventInit = {}) {
    act(() => {
      q(`connection-item-${id}`)!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, ...mods })
      );
    });
  }

  function openMenu(id: string) {
    act(() => {
      q(`connection-item-${id}`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
  }

  const starredIds = () => updateConnection.mock.calls.map((c) => (c as unknown[])[0]);

  it("stars every selected row, with the count in its label", async () => {
    await render([
      makeConnection({ id: "a" }),
      makeConnection({ id: "b", favorite: true }),
      makeConnection({ id: "c" }),
      makeConnection({ id: "d" }),
    ]);
    click("a");
    click("b", { ctrlKey: true });
    click("c", { ctrlKey: true });
    openMenu("a");
    const item = q("context-connection-favorite")!;
    expect(item.textContent).toContain("Add 3 to favorites");
    await act(async () => item.click());
    await flushAsync();
    // The already starred row stays starred; the unselected one is left alone.
    expect(starredIds()).toEqual([
      expect.objectContaining({ id: "a", favorite: true }),
      expect.objectContaining({ id: "c", favorite: true }),
    ]);
  });

  it("unstars every selected row once all of them are starred", async () => {
    await render([
      makeConnection({ id: "a", favorite: true }),
      makeConnection({ id: "b", favorite: true }),
      makeConnection({ id: "c", favorite: true }),
    ]);
    click("a");
    click("b", { ctrlKey: true });
    openMenu("b");
    const item = q("context-connection-favorite")!;
    expect(item.textContent).toContain("Remove 2 from favorites");
    await act(async () => item.click());
    await flushAsync();
    expect(starredIds()).toEqual([
      expect.objectContaining({ id: "a", favorite: false }),
      expect.objectContaining({ id: "b", favorite: false }),
    ]);
  });

  it("acts on the clicked row alone outside a multi-selection", async () => {
    await render([makeConnection({ id: "a" }), makeConnection({ id: "b" })]);
    click("a");
    click("b", { ctrlKey: true });
    click("a");
    openMenu("a");
    const item = q("context-connection-favorite")!;
    expect(item.textContent).toContain("Add to favorites");
    expect(item.textContent).not.toContain("2");
    await act(async () => item.click());
    await flushAsync();
    expect(starredIds()).toEqual([expect.objectContaining({ id: "a", favorite: true })]);
  });
});
