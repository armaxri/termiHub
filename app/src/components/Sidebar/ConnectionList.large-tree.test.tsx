/**
 * The large-tree tools in the Connections tree (#6842):
 *
 * - a collapsed folder shows how many connections it holds (subfolders
 *   included), and says so in its accessible name;
 * - the Connections toolbar's "More tree actions" menu collapses / expands every
 *   folder, clearing a search first, and sorts the top level;
 * - Alt+click on a folder sets its whole subtree;
 * - the folder and root menus offer "Sort by name";
 * - an expanded empty folder says it is empty and how to fill it.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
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

const folder = (
  id: string,
  parentId: string | null = null,
  isExpanded = false
): ConnectionFolder => ({ id, name: id, parentId, isExpanded });

const FOLDERS = [folder("Dev"), folder("Dev/api", "Dev"), folder("Ops", null, true)];
const CONNECTIONS = [conn("web", "Dev"), conn("api1", "Dev/api"), conn("api2", "Dev/api")];

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function openTreeMenu(): Promise<void> {
  const trigger = q("connection-list-tree-menu");
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !q("connection-list-tree-menu-content"); i++) {
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}

function contextMenu(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — large-tree tools (#6842)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let setFoldersExpanded: Mock<(ids: readonly string[], expanded: boolean) => void>;
  let sortFolderByName: Mock<(parentId: string | null) => void>;
  let toggleFolder: Mock<(id: string) => void>;
  let openConnectionEditorTab: Mock<(id: string | null, folderId?: string | null) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    setFoldersExpanded = vi.fn();
    sortFolderByName = vi.fn();
    toggleFolder = vi.fn();
    openConnectionEditorTab = vi.fn();
    useAppStore.setState({
      setFoldersExpanded,
      sortFolderByName,
      toggleFolder,
      openConnectionEditorTab,
    } as never);
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(folders = FOLDERS, connections = CONNECTIONS) {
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

  it("shows a collapsed folder's total count, subfolders included, in its name too", async () => {
    await render();
    expect(q("folder-toggle-Dev-count").textContent).toBe("3");
    expect(q("folder-toggle-Dev").getAttribute("aria-label")).toBe("Dev, 3 connections");
    // An expanded folder shows its rows instead of a count.
    expect(q("folder-toggle-Ops-count")).toBeNull();
    expect(q("folder-toggle-Ops").hasAttribute("aria-label")).toBe(false);
  });

  it("shows no 0 on an empty collapsed folder, but still names it empty (#6895)", async () => {
    await render([...FOLDERS, folder("Empty")]);
    expect(q("folder-toggle-Empty")).not.toBeNull();
    expect(q("folder-toggle-Empty-count")).toBeNull();
    expect(q("folder-toggle-Empty").getAttribute("aria-label")).toBe("Empty, 0 connections");
    // A folder with connections keeps its count.
    expect(q("folder-toggle-Dev-count").textContent).toBe("3");
  });

  it("Collapse all and Expand all set every folder", async () => {
    await render();
    await openTreeMenu();
    await act(async () => q("connection-list-collapse-all").click());
    expect(setFoldersExpanded).toHaveBeenLastCalledWith(["Dev", "Dev/api", "Ops"], false);

    await openTreeMenu();
    await act(async () => q("connection-list-expand-all").click());
    expect(setFoldersExpanded).toHaveBeenLastCalledWith(["Dev", "Dev/api", "Ops"], true);
  });

  it("leaves Collapse all and Expand all out while there are no folders (#9894)", async () => {
    await render([], [conn("a"), conn("b")]);
    await openTreeMenu();
    expect(q("connection-list-collapse-all")).toBeNull();
    expect(q("connection-list-expand-all")).toBeNull();
    expect(q("connection-list-sort-by-name")).not.toBeNull();
  });

  it("the header menu sorts the top level", async () => {
    await render();
    await openTreeMenu();
    await act(async () => q("connection-list-sort-by-name").click());
    expect(sortFolderByName).toHaveBeenCalledWith(null);
  });

  it("Alt+click expands a folder's whole subtree; a plain click toggles only it", async () => {
    await render();
    act(() => {
      q("folder-toggle-Dev").dispatchEvent(
        new MouseEvent("click", { bubbles: true, altKey: true })
      );
    });
    expect(setFoldersExpanded).toHaveBeenCalledWith(["Dev", "Dev/api"], true);
    expect(toggleFolder).not.toHaveBeenCalled();

    act(() => q("folder-toggle-Dev").click());
    expect(toggleFolder).toHaveBeenCalledWith("Dev");
  });

  it("the folder and root menus sort by name", async () => {
    await render();
    contextMenu(q("folder-toggle-Dev"));
    await act(async () => q("context-folder-sort-by-name").click());
    expect(sortFolderByName).toHaveBeenCalledWith("Dev");

    contextMenu(document.querySelector('[role="tree"]') as HTMLElement);
    await act(async () => q("context-root-sort-by-name").click());
    expect(sortFolderByName).toHaveBeenCalledWith(null);
  });

  it("an expanded empty folder says so and offers New connection", async () => {
    await render();
    const hint = q("folder-empty-hint-Ops");
    expect(hint.textContent).toContain("Empty — drag connections here or");
    await act(async () => q("folder-empty-hint-new-Ops").click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new", "Ops");
    // A folder with contents shows no hint.
    expect(q("folder-empty-hint-Dev")).toBeNull();
  });
});
