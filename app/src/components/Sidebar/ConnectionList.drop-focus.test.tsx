/**
 * Focus after a drop (#7991): dropping a focused connection into a closed
 * folder hides its row. Focus must stay in the tree, on the folder it went
 * into, instead of falling to the body (and from there, through focus
 * recovery, to the activity bar). Dropped into an open folder, the moved row
 * keeps focus. dnd-kit's pointer drag cannot run in jsdom, so the real
 * DndContext is wrapped to hand its drag handlers to the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import { flushAsync } from "@/test/flushAsync";

const captured = vi.hoisted(() => ({
  onDragStart: null as ((event: DragStartEvent) => void) | null,
  onDragEnd: null as ((event: DragEndEvent) => void) | null,
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...real,
    DndContext: (props: React.ComponentProps<typeof real.DndContext>) => {
      captured.onDragStart = props.onDragStart ?? null;
      captured.onDragEnd = props.onDragEnd ?? null;
      return React.createElement(real.DndContext, props);
    },
  };
});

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

vi.mock("@/services/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/storage")>()),
  persistFolder: vi.fn(() => Promise.resolve()),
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

function makeFolder(id: string, isExpanded: boolean): ConnectionFolder {
  return { id, name: `Folder ${id}`, parentId: null, isExpanded };
}

setupConnectionsRegion();
setupSettingsRegion();

describe("ConnectionList — focus after a drop (#7991)", () => {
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

  /** Drag the focused connection `id` and drop it on folder `folderId`. */
  async function dropOnFolder(connection: SavedConnection, folderId: string) {
    const data = { current: { type: "connection", connection } };
    act(() => {
      captured.onDragStart!({ active: { id: connection.id, data } } as unknown as DragStartEvent);
    });
    await act(async () => {
      captured.onDragEnd!({
        active: { id: connection.id, data },
        over: { id: folderId, data: { current: { type: "folder" } } },
      } as unknown as DragEndEvent);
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

  it("focuses the closed folder a focused row was dropped into", async () => {
    const c1 = makeConnection("c1", null);
    await mount([makeFolder("f1", false)], [c1]);
    act(() => q("connection-item-c1")!.focus());
    expect(document.activeElement).toBe(q("connection-item-c1"));

    await dropOnFolder(c1, "f1");

    expect(q("connection-item-c1")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-f1"));
    expect(q("folder-toggle-f1")!.tabIndex).toBe(0);
  });

  it("keeps focus on the moved row when the folder it went into is open", async () => {
    const c1 = makeConnection("c1", null);
    await mount([makeFolder("f1", true)], [c1]);
    act(() => q("connection-item-c1")!.focus());

    await dropOnFolder(c1, "f1");

    const moved = q("connection-item-c1");
    expect(moved).not.toBeNull();
    expect(document.activeElement).toBe(moved);
  });

  it("leaves focus alone when the dragged row did not hold it", async () => {
    const c1 = makeConnection("c1", null);
    const c2 = makeConnection("c2", null);
    await mount([makeFolder("f1", false)], [c1, c2]);
    act(() => q("connection-item-c2")!.focus());

    await dropOnFolder(c1, "f1");

    expect(q("connection-item-c1")).toBeNull();
    expect(document.activeElement).toBe(q("connection-item-c2"));
  });
});
