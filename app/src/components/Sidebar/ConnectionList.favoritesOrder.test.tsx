/**
 * #7977: the Favorites group has the user's order, moved the one way every
 * list with a user order moves (#7906): drag, Ctrl/Cmd+Shift+ArrowUp/Down and
 * the row menu's Move up / Move down. The order is the settings'
 * `favoritesOrder`, stored through `reorder_favorites`; a new favorite goes
 * last.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import { TooltipProvider } from "@/components/ui";
import { chooseMenuItem, rightClick } from "@/test/rowMenuContract";
import { reorderFavorites } from "@/services/api";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";
import { expectPointerDraggable } from "@/test/dragDescription";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  reorderFavorites: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

const connection = (id: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  favorite: true,
  config: { type: "local", config: {} } as SavedConnection["config"],
});

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — the user's order of the favorites (#7977)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.mocked(reorderFavorites).mockClear();
    vi.mocked(reorderFavorites).mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const favoriteOrder = () =>
    [...q("favorites-group")!.querySelectorAll('[role="treeitem"]')].map((r) => r.textContent);

  async function render(ids: string[], favoritesOrder?: string[]) {
    seedSettings({ ...baseSettings, ...(favoritesOrder ? { favoritesOrder } : {}) });
    seedConnectionsRegion({ connections: ids.map(connection) });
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

  it("lists the favorites in the stored order, a new one last", async () => {
    await render(["a", "b", "c", "new"], ["saved:c", "saved:a", "saved:b"]);
    expect(favoriteOrder()).toEqual(["c", "a", "b", "new"]);
  });

  it("makes every favorite row draggable, like a connection row", async () => {
    await render(["a", "b"]);
    expectPointerDraggable(q("favorite-item-saved:a")!);
  });

  it("moves a row with Ctrl+Shift+ArrowUp, keeps it focused and stores the order", async () => {
    await render(["a", "b", "c"]);
    const row = q("favorite-item-saved:c")!;
    act(() => {
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        })
      );
    });
    await flushAsync();
    expect(reorderFavorites).toHaveBeenCalledWith(["saved:a", "saved:c", "saved:b"]);
    expect(currentSettingsView().favoritesOrder).toEqual(["saved:a", "saved:c", "saved:b"]);
    expect(favoriteOrder()).toEqual(["a", "c", "b"]);
    expect(document.activeElement).toBe(q("favorite-item-saved:c"));
  });

  it("offers Move up / Move down in the row menu", async () => {
    await render(["a", "b", "c"]);
    rightClick(q("favorite-item-saved:a")!);
    expect(
      document
        .querySelector('[data-testid="favorite-move-up-saved:a"]')!
        .hasAttribute("data-disabled")
    ).toBe(true);
    chooseMenuItem("favorite-move-down-saved:a");
    await flushAsync();
    expect(reorderFavorites).toHaveBeenCalledWith(["saved:b", "saved:a", "saved:c"]);
    expect(favoriteOrder()).toEqual(["b", "a", "c"]);
  });

  it("puts the old order back when storing it fails", async () => {
    vi.mocked(reorderFavorites).mockRejectedValue(new Error("disk full"));
    await render(["a", "b"]);
    rightClick(q("favorite-item-saved:a")!);
    chooseMenuItem("favorite-move-down-saved:a");
    await flushAsync();
    expect(favoriteOrder()).toEqual(["a", "b"]);
  });
});
