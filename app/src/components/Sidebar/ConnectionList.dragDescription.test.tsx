/**
 * What a screen reader hears on a draggable Connections row (#8589). The tree
 * drags by pointer only (no dnd-kit keyboard sensor), and Space on a row
 * connects, so a row must not carry dnd-kit's "press the space bar to pick
 * up" text: its description names the row menu (Shift+F10) instead, and it
 * keeps its tree-item role.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionFolder, RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import { accessibleDescription, expectPointerDraggable } from "@/test/dragDescription";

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

const WORK: ConnectionFolder = { id: "Work", name: "Work", parentId: null, isExpanded: true };
const connection = (id: string, folderId: string | null): SavedConnection => ({
  id,
  name: id.split("/").pop()!,
  folderId,
  config: { type: "local", config: {} } as SavedConnection["config"],
});

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — drag description (#8589)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({
      connections: [connection("Work/Build Box", "Work"), connection("Laptop", null)],
      folders: [WORK],
    });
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

  const el = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

  it("describes a connection row by its menu, not by a space-bar drag", async () => {
    await render();
    for (const id of ["connection-item-Work/Build Box", "connection-item-Laptop"]) {
      expectPointerDraggable(el(id));
      expect(el(id).getAttribute("role")).toBe("treeitem");
    }
  });

  it("describes a folder row the same way", async () => {
    await render();
    expectPointerDraggable(el("folder-toggle-Work"));
  });

  it("puts no dnd-kit space-bar text anywhere in the document", async () => {
    await render();
    expect(document.body.textContent).not.toMatch(/press the space bar/i);
    // The description lives outside the tree: a tree may only hold its items.
    const id = el("connection-item-Laptop").getAttribute("aria-describedby")!;
    expect(container.querySelector(`#${id}`)).toBeNull();
    expect(accessibleDescription(el("connection-item-Laptop"))).not.toBe("");
  });
});
