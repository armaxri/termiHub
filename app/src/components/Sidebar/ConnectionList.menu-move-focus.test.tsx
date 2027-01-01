/**
 * Focus after a Move to folder from the row menu (#10020): the menu move is
 * the keyboard alternative to a drag (WCAG 2.5.7), so it keeps focus where a
 * drop does (#7991). Moved into a closed folder, the row goes away with the
 * menu's trigger; focus stays in the tree, on that folder, instead of falling
 * to the body and on to the activity bar. Into an open folder the moved row
 * keeps it. Driven with real keys: Shift+F10, ArrowRight, Enter.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";
import { moveToFolderByKeys } from "@/test/menuMove";
import { keyDown } from "@/test/rowMenuContract";
import { installFocusRecovery } from "@/services/focusRecovery";
import { installClock, type TimerHandle } from "@/utils/clock";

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
  frontendError: vi.fn(),
}));

vi.mock("@/services/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/storage")>()),
  persistFolder: vi.fn(() => Promise.resolve()),
  persistFolderMove: vi.fn(() => new Promise<string>(() => {})),
  persistConnection: vi.fn(() => new Promise<string>(() => {})),
}));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

function makeConnection(id: string, folderId: string | null): SavedConnection {
  return {
    id,
    name: `Connection ${id}`,
    folderId,
    icon: undefined,
    sourceFile: undefined,
    config: { type: "local", config: {} } as SavedConnection["config"],
    terminalOptions: undefined,
  };
}

function makeFolder(
  id: string,
  isExpanded: boolean,
  parentId: string | null = null
): ConnectionFolder {
  return { id, name: `Folder ${id}`, parentId, isExpanded };
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — focus after a menu Move to folder (#10020)", () => {
  let container: HTMLDivElement;
  let root: Root;

  const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

  async function mount(folders: ConnectionFolder[], connections: SavedConnection[]) {
    seedConnectionsRegion({ folders, connections });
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

  it("focuses the closed folder a connection was moved into", async () => {
    await mount([makeFolder("f1", false)], [makeConnection("c1", null)]);

    await moveToFolderByKeys(q("connection-item-c1")!, "context-connection-move-folder", "f1");

    expect(q("connection-item-c1")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-f1"));
    expect(q("folder-toggle-f1")!.tabIndex).toBe(0);
  });

  it("keeps focus on the moved connection when the folder is open", async () => {
    await mount([makeFolder("f1", true)], [makeConnection("c1", null)]);

    await moveToFolderByKeys(q("connection-item-c1")!, "context-connection-move-folder", "f1");

    const moved = q("connection-item-c1");
    expect(moved).not.toBeNull();
    expect(document.activeElement).toBe(moved);
  });

  it("focuses the closed folder a multi-selection was moved into", async () => {
    await mount(
      [makeFolder("f1", false)],
      [makeConnection("c1", null), makeConnection("c2", null), makeConnection("c3", null)]
    );
    act(() => q("connection-item-c1")!.focus());
    keyDown(q("connection-item-c1")!, "ArrowDown", { shiftKey: true });
    expect(document.activeElement).toBe(q("connection-item-c2"));

    await moveToFolderByKeys(q("connection-item-c2")!, "context-connection-move-folder", "f1");

    expect(q("connection-item-c1")).toBeNull();
    expect(q("connection-item-c2")).toBeNull();
    expect(q("connection-item-c3")).not.toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-f1"));
  });

  it("focuses the closed folder a folder was moved into", async () => {
    await mount([makeFolder("f1", false), makeFolder("f2", true)], []);

    await moveToFolderByKeys(q("folder-toggle-f2")!, "context-folder-move-folder", "f1");

    expect(q("folder-toggle-f2")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-f1"));
  });

  it("wins over focus recovery, which would send focus to the activity bar", async () => {
    // The app's layout: the tree in the sidebar, its view's activity-bar item.
    const nav = document.createElement("nav");
    nav.className = "activity-bar";
    const item = document.createElement("button");
    item.setAttribute("data-view", "connections");
    nav.appendChild(item);
    document.body.appendChild(nav);
    const aside = document.createElement("aside");
    aside.className = "sidebar";
    aside.setAttribute("data-view", "connections");
    document.body.appendChild(aside);
    aside.appendChild(container);
    // Focus recovery runs after the next frame plus a task: both deferred to
    // the event loop's check phase, which flushAsync waits for.
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      setImmediate(() => cb(0));
      return 1;
    });
    // Longer timers (the move's watch window) never fire within the test.
    const restoreClock = installClock({
      setTimeout: (cb, ms) =>
        (ms ? undefined : setImmediate(cb as () => void)) as unknown as TimerHandle,
      clearTimeout: () => {},
    });
    const uninstall = installFocusRecovery();
    try {
      await mount([makeFolder("f1", false)], [makeConnection("c1", null)]);

      await moveToFolderByKeys(q("connection-item-c1")!, "context-connection-move-folder", "f1");
      // Let focus recovery's frame and task run.
      await flushAsync();
      await flushAsync();

      expect(document.activeElement).toBe(q("folder-toggle-f1"));
    } finally {
      uninstall();
      restoreClock();
      vi.unstubAllGlobals();
      nav.remove();
      aside.remove();
    }
  });
});
