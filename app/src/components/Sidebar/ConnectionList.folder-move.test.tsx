/**
 * Moving folders in the Connections tree (#6839): the folder menu's Move to
 * folder ▸ (without the folder itself and its subfolders), Move up and Move
 * down, and Ctrl/Cmd+Shift+Up/Down on a focused folder row. All of them go
 * through the store's `moveFolder` (the drag path too; its drop rules are in
 * `folderMove.test.ts`). The folder row is draggable.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { checkA11y } from "@/test/axe";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import { expectPointerDraggable } from "@/test/dragDescription";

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

const folder = (id: string, name: string, parentId: string | null = null): ConnectionFolder => ({
  id,
  name,
  parentId,
  isExpanded: true,
});

/** Customers, Prod (with Prod/Db), Staging. */
const FOLDERS = [
  folder("Customers", "Customers"),
  folder("Prod", "Prod"),
  folder("Prod/Db", "Db", "Prod"),
  folder("Staging", "Staging"),
];

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — move folders (#6839)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let moveFolder: Mock<(id: string, parentId: string | null, index: number | null) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
    moveFolder = vi.fn();
    useAppStore.setState({ moveFolder });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({ connections: [], folders: FOLDERS });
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

  const row = (id: string) =>
    container.querySelector(`[data-testid="folder-toggle-${id}"]`) as HTMLElement;
  const menuItem = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const isDisabled = (testId: string) => menuItem(testId)?.hasAttribute("data-disabled");

  async function openMenu(id: string) {
    await act(async () => {
      row(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flushAsync();
  }

  async function select(testId: string) {
    await act(async () => {
      menuItem(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();
  }

  async function openMoveToFolder(id: string) {
    await openMenu(id);
    const trigger = menuItem("context-folder-move-folder")!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await flushAsync();
  }

  function pressMove(el: HTMLElement, key: "ArrowUp" | "ArrowDown", mod: "ctrlKey" | "metaKey") {
    act(() => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key, shiftKey: true, [mod]: true, bubbles: true })
      );
    });
  }

  it("the folder row is draggable", async () => {
    await render();
    expectPointerDraggable(row("Prod"));
    // Still a tree item, not a button.
    expect(row("Prod").getAttribute("role")).toBe("treeitem");
  });

  it("Move to folder leaves out the folder itself and its subfolders", async () => {
    await render();
    await openMoveToFolder("Prod");
    expect(menuItem("context-folder-move-folder-submenu")).not.toBeNull();
    expect(menuItem("context-folder-move-folder-Customers")).not.toBeNull();
    expect(menuItem("context-folder-move-folder-Staging")).not.toBeNull();
    expect(menuItem("context-folder-move-folder-Prod")).toBeNull();
    expect(menuItem("context-folder-move-folder-Prod/Db")).toBeNull();
    // Already at the top level.
    expect(isDisabled("context-folder-move-folder-root")).toBe(true);

    await select("context-folder-move-folder-Customers");
    expect(moveFolder).toHaveBeenCalledWith("Prod", "Customers", null);
  });

  it("a nested folder can move to the top level, its parent shows as current", async () => {
    await render();
    await openMoveToFolder("Prod/Db");
    expect(isDisabled("context-folder-move-folder-Prod")).toBe(true);
    await select("context-folder-move-folder-root");
    expect(moveFolder).toHaveBeenCalledWith("Prod/Db", null, null);
  });

  it("Move up / Move down reorder among siblings and are disabled at the ends", async () => {
    await render();
    await openMenu("Customers");
    expect(isDisabled("context-folder-move-up")).toBe(true);
    await select("context-folder-move-down");
    expect(moveFolder).toHaveBeenCalledWith("Customers", null, 1);

    await openMenu("Staging");
    expect(isDisabled("context-folder-move-down")).toBe(true);
    await select("context-folder-move-up");
    expect(moveFolder).toHaveBeenLastCalledWith("Staging", null, 1);
  });

  it("Ctrl/Cmd+Shift+Up/Down moves a focused folder", async () => {
    await render();
    pressMove(row("Prod"), "ArrowUp", "ctrlKey");
    expect(moveFolder).toHaveBeenCalledWith("Prod", null, 0);
    pressMove(row("Prod"), "ArrowDown", "metaKey");
    expect(moveFolder).toHaveBeenLastCalledWith("Prod", null, 2);
    // The only subfolder cannot move.
    moveFolder.mockClear();
    pressMove(row("Prod/Db"), "ArrowDown", "ctrlKey");
    expect(moveFolder).not.toHaveBeenCalled();
  });

  it("has no axe violations with the folder move submenu open", async () => {
    await render();
    await openMoveToFolder("Prod");
    expect(await checkA11y()).toHaveNoViolations();
  });
});
