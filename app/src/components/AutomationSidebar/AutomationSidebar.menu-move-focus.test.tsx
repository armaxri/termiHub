/**
 * Focus after a Move to folder from the row menu (#10020): the menu move is
 * the keyboard alternative to a drag (WCAG 2.5.7), so it keeps focus where a
 * drop does (#7991). Into a closed folder the moved row goes away with the
 * menu's trigger, and focus used to fall to the body and on to the activity
 * bar. Now it stays in the tree: on the moved row when it still shows, else
 * on the folder it went into. Driven with real keys: Shift+F10 on the row,
 * ArrowRight into the submenu, Enter on the folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { moveToFolderByKeys } from "@/test/menuMove";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { AutomationSidebar } from "./AutomationSidebar";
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
const folder = (
  id: string,
  name: string,
  isExpanded: boolean,
  parentId: string | null = null
): AutomationFolder => ({ id, name, parentId, isExpanded });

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

describe("automations — focus after a menu Move to folder (#10020)", () => {
  it("focuses the closed folder an automation was moved into", async () => {
    await render([folder("deploy", "Deploy", false)]);

    await moveToFolderByKeys(q("automation-item-a")!, "automation-menu-move-folder-a", "deploy");

    expect(q("automation-item-a")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-deploy"));
  });

  it("keeps focus on the moved automation when the folder is open", async () => {
    await render([folder("deploy", "Deploy", true)]);

    await moveToFolderByKeys(q("automation-item-a")!, "automation-menu-move-folder-a", "deploy");

    const moved = q("automation-item-a");
    expect(moved?.getAttribute("aria-level")).toBe("2");
    expect(document.activeElement).toBe(moved);
  });

  it("focuses the closed folder a folder was moved into", async () => {
    await render([folder("deploy", "Deploy", false), folder("nightly", "Nightly", true)]);

    await moveToFolderByKeys(q("folder-toggle-nightly")!, "context-folder-move-folder", "deploy");

    expect(q("folder-toggle-nightly")).toBeNull();
    expect(document.activeElement).toBe(q("folder-toggle-deploy"));
  });
});
