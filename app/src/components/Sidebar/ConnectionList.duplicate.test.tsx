/**
 * Duplicate, Copy and Paste in the Connections tree (#6841).
 *
 * - Duplicate (menu or Ctrl/Cmd+D) acts on the visible selection, and the
 *   copies end up selected and focused.
 * - Copy (menu or Ctrl/Cmd+C) holds the rows; Paste (folder / root menu or
 *   Ctrl/Cmd+V) duplicates them into the folder, opening a collapsed one.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import type { DuplicateTarget } from "@/store/slices/connectionDuplicate";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider, toast } from "@/components/ui";
import type { AppSettings, ConnectionFolder, SavedConnection } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const baseSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

function conn(id: string, folderId: string | null = null): SavedConnection {
  return { id, name: id, folderId, config: { type: "local", config: { shell: "bash" } } };
}

const folder = (id: string, isExpanded = true): ConnectionFolder => ({
  id,
  name: id,
  parentId: null,
  isExpanded,
});

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const row = (id: string) => q(`connection-item-${id}`);

function click(id: string, mods: MouseEventInit = {}) {
  act(() => {
    row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...mods }));
  });
}

function contextMenu(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

function press(el: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...mods }));
  });
}

function selectedIds(): string[] {
  return [...document.querySelectorAll('[role="treeitem"][aria-selected="true"]')]
    .map((el) => el.getAttribute("data-testid")?.replace("connection-item-", "") ?? "")
    .filter(Boolean);
}

setupConnectionsRegion();
setupSettingsRegion();

type DuplicateFn = (ids: readonly string[], target?: DuplicateTarget) => Promise<string[]>;

describe("ConnectionList — duplicate, copy and paste (#6841)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let duplicateConnections: Mock<DuplicateFn>;
  let toggleFolder: Mock<(id: string) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    // Stand in for the store: each copy lands right after its original (or at
    // the end of the paste folder), like the backend places it.
    duplicateConnections = vi.fn<DuplicateFn>(async (ids, target = {}) => {
      const view = currentConnectionsView();
      const connections = [...view.connections];
      const made: string[] = [];
      for (const id of ids) {
        const original = connections.find((c) => c.id === id)!;
        const folderId = target.folderId === undefined ? original.folderId : target.folderId;
        const copy = { ...original, id: `${id}-copy`, name: `Copy of ${id}`, folderId };
        if (target.folderId === undefined) {
          connections.splice(connections.indexOf(original) + 1, 0, copy);
        } else connections.push(copy);
        made.push(copy.id);
      }
      seedConnectionsRegion({ connections });
      return made;
    });
    toggleFolder = vi.fn<(id: string) => void>();
    useAppStore.setState({ duplicateConnections, toggleFolder });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(connections: SavedConnection[], folders: ConnectionFolder[] = []) {
    seedConnectionsRegion({ folders, connections });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      )
    );
    await flushAsync();
  }

  it("Duplicate selects and focuses the copy right after the original", async () => {
    await render([conn("web01"), conn("web02")]);
    click("web02");
    contextMenu(row("web01"));
    expect(q("context-connection-duplicate").textContent).toMatch(/Duplicate(⌘|Ctrl\+)D/);
    await act(async () => q("context-connection-duplicate").click());
    await flushAsync();

    expect(duplicateConnections).toHaveBeenCalledWith(["web01"]);
    expect(selectedIds()).toEqual(["web01-copy"]);
    expect(document.activeElement).toBe(row("web01-copy"));
  });

  it("Ctrl/Cmd+D duplicates the visible selection, in tree order", async () => {
    await render([conn("a"), conn("b"), conn("c")]);
    click("a");
    click("c", { ctrlKey: true });
    await act(async () => press(row("c"), "d", { ctrlKey: true }));
    await flushAsync();

    expect(duplicateConnections).toHaveBeenCalledWith(["a", "c"]);
    expect(selectedIds()).toEqual(["a-copy", "c-copy"]);
  });

  it("Ctrl/Cmd+D on a folder row does nothing", async () => {
    await render([conn("a", "Lab")], [folder("Lab")]);
    press(q("folder-toggle-Lab"), "d", { metaKey: true });
    expect(duplicateConnections).not.toHaveBeenCalled();
  });

  it("Paste stays disabled until something is copied", async () => {
    await render([conn("a")], [folder("Prod")]);
    contextMenu(q("folder-toggle-Prod"));
    expect(q("context-folder-paste").getAttribute("aria-disabled")).toBe("true");
  });

  it("Ctrl/Cmd+C then Ctrl/Cmd+V on a folder pastes copies into it", async () => {
    await render([conn("a"), conn("b")], [folder("Prod")]);
    click("a");
    click("b", { ctrlKey: true });
    const info = vi.spyOn(toast, "info");
    press(row("b"), "c", { ctrlKey: true });
    expect(info).toHaveBeenCalledWith("Copied 2 connections", expect.anything());
    info.mockRestore();

    await act(async () => press(q("folder-toggle-Prod"), "v", { ctrlKey: true }));
    await flushAsync();

    expect(duplicateConnections).toHaveBeenCalledWith(["a", "b"], { folderId: "Prod" });
    expect(selectedIds()).toEqual(["a-copy", "b-copy"]);
  });

  it("the menus copy and paste, opening a collapsed target folder", async () => {
    await render([conn("a")], [folder("Prod", false)]);
    contextMenu(row("a"));
    act(() => q("context-connection-copy").click());

    contextMenu(q("folder-toggle-Prod"));
    await act(async () => q("context-folder-paste").click());
    expect(toggleFolder).toHaveBeenCalledWith("Prod");
    expect(duplicateConnections).toHaveBeenCalledWith(["a"], { folderId: "Prod" });
  });

  it("Ctrl/Cmd+V on a connection pastes into its folder, and the root menu to the top level", async () => {
    await render([conn("a"), conn("x", "Prod")], [folder("Prod")]);
    press(row("a"), "c", { metaKey: true });
    await act(async () => press(row("x"), "v", { metaKey: true }));
    expect(duplicateConnections).toHaveBeenLastCalledWith(["a"], { folderId: "Prod" });

    contextMenu(q("connection-list-group-connections").querySelector('[role="tree"]')!);
    await act(async () => q("context-root-paste").click());
    expect(duplicateConnections).toHaveBeenLastCalledWith(["a"], { folderId: null });
  });
});
