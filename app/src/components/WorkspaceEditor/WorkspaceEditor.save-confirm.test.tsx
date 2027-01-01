/**
 * #8953: the editor's Save confirms through the one workspace-save
 * confirmation. With the Workspaces list off screen a toast says what was
 * saved and offers to show it; with the list showing, its row mark does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useSavedRows } from "@/store/savedRows";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { click } from "@/test/dirtyDismiss";
import type { WorkspaceDefinition } from "@/types/workspace";
import { WorkspaceEditor } from "./WorkspaceEditor";

const loaded = vi.hoisted(() => ({ workspace: null as WorkspaceDefinition | null }));
const toastSuccess = vi.hoisted(() => vi.fn());

vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: vi.fn(() => Promise.resolve(loaded.workspace)),
}));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, success: (...args: unknown[]) => toastSuccess(...args) },
  };
});

const twoTabs = {
  type: "leaf" as const,
  tabs: [{ connectionRef: "local" }, { connectionRef: "local" }],
};

const TAB_ID = "tab-ws-edit";
let container: HTMLDivElement;
let root: Root;

setupConnectionsRegion();

async function renderAndSave() {
  loaded.workspace = { id: "ws-1", name: "Ops", tabGroups: [{ name: "Main", layout: twoTabs }] };
  act(() => {
    root.render(
      withTooltip(<WorkspaceEditor tabId={TAB_ID} meta={{ workspaceId: "ws-1" }} isVisible />)
    );
  });
  await flushAsync();
  click("workspace-save-btn");
  await flushAsync();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  toastSuccess.mockClear();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    saveWorkspaceToBackend: vi.fn(() => Promise.resolve()),
    closeTab: vi.fn(),
  });
  seedLayoutState({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rootPanel: { type: "leaf", id: "panel-ws", tabs: [{ id: TAB_ID }] } as any,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("WorkspaceEditor — Save confirms (#8953)", () => {
  it("toasts what was saved, with Show, while the Workspaces list is not on screen", async () => {
    useAppStore.setState({ sidebarView: "connections" });
    await renderAndSave();
    expect(useAppStore.getState().saveWorkspaceToBackend).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith(
      "Saved workspace “Ops” · 2 tabs",
      expect.objectContaining({ link: expect.objectContaining({ label: "Show" }) })
    );

    // Show opens the Workspaces list.
    const { link } = toastSuccess.mock.calls[0][1] as { link: { onClick: () => void } };
    act(() => link.onClick());
    expect(useAppStore.getState().sidebarView).toBe("workspaces");
  });

  it("marks the saved row and raises no toast while the Workspaces list shows", async () => {
    useAppStore.setState({ sidebarView: "workspaces", sidebarCollapsed: false });
    await renderAndSave();
    expect(useSavedRows.getState().saved.workspaces?.id).toBe("ws-1");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("saves on Ctrl+S from the name field, as Save does (#10061)", async () => {
    loaded.workspace = { id: "ws-1", name: "Ops", tabGroups: [{ name: "Main", layout: twoTabs }] };
    act(() => {
      root.render(
        withTooltip(<WorkspaceEditor tabId={TAB_ID} meta={{ workspaceId: "ws-1" }} isVisible />)
      );
    });
    await flushAsync();
    const name = container.querySelector<HTMLInputElement>('[data-testid="workspace-name-input"]')!;
    act(() => name.focus());
    const ev = new KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void name.dispatchEvent(ev));
    await flushAsync();
    expect(ev.defaultPrevented).toBe(true);
    expect(useAppStore.getState().saveWorkspaceToBackend).toHaveBeenCalled();
  });
});
