/**
 * Tests for multi-select behavior in the connection sidebar.
 *
 * Ctrl/Meta+Click toggles individual selection, Shift+Click range-selects,
 * plain click single-selects, Escape and clicking empty space clear selection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection, ConnectionFolder } from "@/types/connection";
import type { RemoteAgentDefinition } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { pressEscapeInDialog } from "@/test/escapeInDialog";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  deleteConnectionFromBackend: vi.fn(() => Promise.resolve()),
  stopPersistentSession: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("./AgentNode", () => ({
  AgentNode: ({
    agent,
    sectionRef,
  }: {
    agent: RemoteAgentDefinition;
    sectionRef?: (el: HTMLDivElement | null) => void;
  }) =>
    React.createElement("div", {
      ref: sectionRef,
      "data-testid": `agent-node-${agent.id}`,
    }),
}));

function makeConnection(overrides: Partial<SavedConnection> = {}): SavedConnection {
  const id = overrides.id ?? "conn-1";
  return {
    id,
    name: `Connection ${id}`,
    folderId: null,
    icon: undefined,
    sourceFile: undefined,
    config: { type: "local", config: {} } as SavedConnection["config"],
    terminalOptions: undefined,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<ConnectionFolder> = {}): ConnectionFolder {
  return {
    id: "folder-1",
    name: "Test Folder",
    parentId: null,
    isExpanded: true,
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

/** Mount the list and let its projection subscriptions settle inside act (#3860). */
async function renderList(root: Root): Promise<void> {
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

describe("ConnectionList — multi-select", () => {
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

  it("plain click selects a single connection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(item.classList.contains("connection-tree__item--selected")).toBe(true);
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(false);
  });

  it("plain click on a different connection moves selection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.click();
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(false);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Ctrl+Click adds a second connection to the selection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Ctrl+Click on an already-selected connection deselects it", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    // Both selected; now Ctrl+Click item1 to deselect it
    act(() => {
      item1.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(false);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Meta+Click (macOS) also toggles selection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { metaKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Shift+Click selects a range of connections in order", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "conn-1" }),
        makeConnection({ id: "conn-2" }),
        makeConnection({ id: "conn-3" }),
      ],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;
    const item3 = container.querySelector('[data-testid="connection-item-conn-3"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item3.dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item3.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Shift+Click range works in reverse direction", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "conn-1" }),
        makeConnection({ id: "conn-2" }),
        makeConnection({ id: "conn-3" }),
      ],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;
    const item3 = container.querySelector('[data-testid="connection-item-conn-3"]') as HTMLElement;

    act(() => {
      item3.click();
    });
    act(() => {
      item1.dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item3.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Escape key clears the selection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    expect(container.querySelectorAll(".connection-tree__item--selected").length).toBe(2);

    act(() => {
      item2.focus();
      item2.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });

    expect(container.querySelectorAll(".connection-tree__item--selected").length).toBe(0);
  });

  it("Escape outside the list never clears its selection (#9721)", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" }), makeConnection({ id: "conn-2" })],
    });
    await renderList(root);
    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;
    act(() => item1.click());
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelectorAll(".connection-tree__item--selected").length).toBe(2);
  });

  it("Escape in the bulk-delete confirm keeps the selection (#9721)", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "conn-1" }),
        makeConnection({ id: "conn-2" }),
        makeConnection({ id: "conn-3" }),
      ],
    });
    await renderList(root);
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const item1 = q("connection-item-conn-1")!;
    const item3 = q("connection-item-conn-3")!;
    act(() => item1.click());
    act(() => {
      item3.dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    });
    expect(container.querySelectorAll(".connection-tree__item--selected").length).toBe(3);

    act(() => {
      item3.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    act(() => q("context-connection-delete")!.click());
    const dialog = q("confirm-delete-dialog")!;
    expect(dialog.textContent).toContain("Delete 3 connections?");

    pressEscapeInDialog(dialog);
    await flushAsync();

    expect(q("confirm-delete-dialog")).toBeNull();
    expect(container.querySelectorAll(".connection-tree__item--selected").length).toBe(3);
  });

  it("clicking on empty space in the tree clears selection", async () => {
    seedConnectionsRegion({
      connections: [makeConnection({ id: "conn-1" })],
    });

    await renderList(root);

    const item = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(item.classList.contains("connection-tree__item--selected")).toBe(true);

    // Click on the tree container (empty space), not on a connection item
    const tree = container.querySelector(".connection-list__tree") as HTMLElement;
    act(() => {
      tree.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(item.classList.contains("connection-tree__item--selected")).toBe(false);
  });

  it("connections inside expanded folders are included in Shift+Click range", async () => {
    const folder = makeFolder({ id: "folder-1", isExpanded: true });
    seedConnectionsRegion({
      folders: [folder],
      connections: [
        makeConnection({ id: "conn-1", folderId: "folder-1" }),
        makeConnection({ id: "conn-2", folderId: "folder-1" }),
        makeConnection({ id: "conn-3" }),
      ],
    });

    await renderList(root);

    const item1 = container.querySelector('[data-testid="connection-item-conn-1"]') as HTMLElement;
    const item3 = container.querySelector('[data-testid="connection-item-conn-3"]') as HTMLElement;
    const item2 = container.querySelector('[data-testid="connection-item-conn-2"]') as HTMLElement;

    act(() => {
      item1.click();
    });
    act(() => {
      item3.dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    });

    expect(item1.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item2.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(item3.classList.contains("connection-tree__item--selected")).toBe(true);
  });

  it("Ctrl+Click two of three, context-menu Delete, confirm → only the third remains (MT-CONN-33)", async () => {
    seedConnectionsRegion({
      connections: [
        makeConnection({ id: "conn-1" }),
        makeConnection({ id: "conn-2" }),
        makeConnection({ id: "conn-3" }),
      ],
    });

    await renderList(root);

    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const item1 = q("connection-item-conn-1")!;
    const item2 = q("connection-item-conn-2")!;

    act(() => {
      item1.click();
    });
    act(() => {
      item2.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    act(() => {
      item2.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    const del = q("context-connection-delete");
    expect(del).not.toBeNull();
    act(() => del!.click());

    const dialog = q("confirm-delete-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("Delete 2 connections?");

    await act(async () => {
      q("confirm-delete-confirm")!.click();
    });
    await flushAsync();

    await vi.waitFor(() => {
      expect(q("connection-item-conn-1")).toBeNull();
      expect(q("connection-item-conn-2")).toBeNull();
    });
    expect(q("connection-item-conn-3")).not.toBeNull();
    expect(q("confirm-delete-dialog")).toBeNull();
  });
});
