/**
 * Focus after a drop into an automation folder (#7991): a focused automation
 * dropped into a closed folder hides its row. Focus stays in the tree, on that
 * folder, instead of falling to the body and on to the activity bar. dnd-kit's
 * pointer drag cannot run in jsdom, so the real DndContext is wrapped to hand
 * its drag handlers to the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";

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

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { AutomationSidebar } from "./AutomationSidebar";
import { AUTOMATION_FOLDER_DROP_TYPE, AUTOMATION_REORDER_TYPE } from "./useAutomationTree";
import { useAutomationSections } from "./automationSections";

setupConnectionsRegion();

const automation = (id: string, name: string, folderId?: string): Automation => ({
  id,
  name,
  tags: [],
  triggers: [],
  createdAt: "",
  updatedAt: "",
  steps: [{ kind: "send-command", command: "true" }],
  ...(folderId ? { folderId } : {}),
});
const folder = (id: string, name: string, isExpanded: boolean): AutomationFolder => ({
  id,
  name,
  parentId: null,
  isExpanded,
});

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function render(folders: AutomationFolder[]): Promise<void> {
  useAppStore.setState({
    ...automationLibraryState([automation("a", "Alpha"), automation("b", "Bravo")]),
    automationFolders: folders,
  });
  await act(async () => root.render(withTooltip(<AutomationSidebar />)));
  await flushAsync();
}

/** Drag automation `id` (from the top level) and drop it on folder `folderId`. */
async function dropOnFolder(id: string, folderId: string): Promise<void> {
  const data = { current: { type: AUTOMATION_REORDER_TYPE, folderId: null } };
  act(() => captured.onDragStart!({ active: { id, data } } as unknown as DragStartEvent));
  await act(async () => {
    captured.onDragEnd!({
      active: { id, data },
      over: { id: folderId, data: { current: { type: AUTOMATION_FOLDER_DROP_TYPE } } },
    } as unknown as DragEndEvent);
  });
  await flushAsync();
}

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockClear();
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ loadAutomationRuns: vi.fn(() => Promise.resolve()) });
  useAutomationSections.setState(useAutomationSections.getInitialState());
  seedConnectionsRegion({ connections: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

describe("automation folders — focus after a drop (#7991)", () => {
  it("focuses the closed folder a focused automation was dropped into", async () => {
    await render([folder("deploy", "Deploy", false)]);
    act(() => q("automation-item-a")!.focus());
    expect(document.activeElement).toBe(q("automation-item-a"));

    await dropOnFolder("a", "deploy");

    expect(q("automation-item-a")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-deploy"));
    expect(q("folder-toggle-deploy")!.tabIndex).toBe(0);
  });

  it("keeps focus on the moved automation when the folder is open", async () => {
    await render([folder("deploy", "Deploy", true)]);
    act(() => q("automation-item-a")!.focus());

    await dropOnFolder("a", "deploy");

    const moved = q("automation-item-a");
    expect(moved?.getAttribute("aria-level")).toBe("2");
    expect(document.activeElement).toBe(moved);
  });
});
