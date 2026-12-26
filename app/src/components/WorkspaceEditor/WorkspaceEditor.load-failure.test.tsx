/**
 * #8958: a workspace editor whose saved workspace fails to load is a failure
 * state, never a blank draft under the stored id. It shows the reason with
 * Retry and Close tab, offers no form and no Save, and the store refuses a
 * save of that id while it is unloaded. A draft carried in from another
 * window still opens, but Save asks before it replaces the stored workspace.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { click, typeInto, byTestId } from "@/test/dirtyDismiss";
import { hydrateInDestination, moveTabs, seedSingleTab } from "@/test/formDraftMove";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { loadWorkspace, saveWorkspace } from "@/services/workspaceApi";
import type { TerminalTab } from "@/types/terminal";
import type { WorkspaceDefinition } from "@/types/workspace";
import { WorkspaceEditor } from "./WorkspaceEditor";

const WORKSPACE: WorkspaceDefinition = {
  id: "ws-1",
  name: "Release night",
  description: "deploy",
  tabGroups: [{ name: "Ops", layout: { type: "leaf", tabs: [{ connectionRef: "local" }] } }],
  settings: { defaultWorkingDirectory: "/srv" },
  windows: [],
};

vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(() => Promise.resolve()),
  getWorkspaces: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-ws-edit";
let container: HTMLDivElement;
let root: Root;

setupConnectionsRegion();

async function render(tabId: string, workspaceId: string | null) {
  act(() => {
    root.render(
      withTooltip(<WorkspaceEditor key={tabId} tabId={tabId} meta={{ workspaceId }} isVisible />)
    );
  });
  await flushAsync();
}

const query = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const failLoad = () =>
  vi.mocked(loadWorkspace).mockRejectedValueOnce(new Error("workspace file is corrupt"));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearEditorBuffers();
  vi.mocked(loadWorkspace).mockResolvedValue(WORKSPACE);
  // The real store save action, so its guard runs against the mocked API.
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    workspaces: [{ id: "ws-1", name: "Release night" } as never],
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

describe("WorkspaceEditor — a failed load is a failure state (#8958)", () => {
  it("shows the reason with Retry and Close tab, not a blank draft", async () => {
    failLoad();
    await render(TAB_ID, "ws-1");

    expect(query("workspace-editor-load-error")).not.toBeNull();
    expect(query("file-editor-error-title")?.textContent).toBe("Couldn't open “Release night”");
    expect(query("file-editor-error-reason")?.textContent).toContain("workspace file is corrupt");
    expect(query("file-editor-error-retry")).not.toBeNull();
    expect(query("file-editor-error-close")).not.toBeNull();
    // No editable form, no Save.
    expect(query("workspace-name-input")).toBeNull();
    expect(query("workspace-save-btn")).toBeNull();
    // Nothing of the user's to lose, so the tab is not dirty.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBeFalsy();
  });

  it("Close tab closes the editor", async () => {
    failLoad();
    await render(TAB_ID, "ws-1");
    click("file-editor-error-close");
    expect(useAppStore.getState().closeTab).toHaveBeenCalledWith(TAB_ID, "panel-ws");
  });

  it("the store refuses to save the unloaded id; the API is never called", async () => {
    failLoad();
    await render(TAB_ID, "ws-1");

    const blank: WorkspaceDefinition = {
      id: "ws-1",
      name: "Release night",
      tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [] } }],
    };
    await expect(useAppStore.getState().saveWorkspaceToBackend(blank)).rejects.toThrow(
      /hasn't loaded/
    );
    expect(saveWorkspace).not.toHaveBeenCalled();
  });

  it("Retry loads the workspace and Save then keeps its settings and windows", async () => {
    failLoad();
    await render(TAB_ID, "ws-1");

    click("file-editor-error-retry");
    await flushAsync();

    expect(query("workspace-editor-load-error")).toBeNull();
    expect((byTestId("workspace-name-input") as HTMLInputElement).value).toBe("Release night");
    expect(loadWorkspace).toHaveBeenCalledTimes(2);

    click("workspace-save-btn");
    await flushAsync();
    expect(saveWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ws-1",
        name: "Release night",
        tabGroups: WORKSPACE.tabGroups,
        settings: WORKSPACE.settings,
        windows: [],
      })
    );
  });
});

describe("WorkspaceEditor — a carried draft over a failed load (#8958)", () => {
  function editorTab(): TerminalTab {
    return {
      id: "tab-src",
      sessionId: null,
      title: "Edit: Release night",
      connectionType: "local",
      contentType: "workspace-editor",
      config: { type: "local", config: {} },
      panelId: "panel-src",
      isActive: true,
      workspaceEditorMeta: { workspaceId: "ws-1" },
    };
  }

  async function openCarriedDraftWithFailedLoad(): Promise<string> {
    seedSingleTab(editorTab());
    await render("tab-src", "ws-1");
    typeInto("workspace-name-input", "Release night (edited)");
    const record = await moveTabs();
    act(() => root.unmount());
    root = createRoot(container);
    const newTabId = hydrateInDestination(record, "panel-dst");
    failLoad();
    await render(newTabId, "ws-1");
    return newTabId;
  }

  it("keeps the edits, says the load failed, and Save asks before replacing", async () => {
    const newTabId = await openCarriedDraftWithFailedLoad();

    expect(query("workspace-editor-load-notice")?.textContent).toContain(
      "workspace file is corrupt"
    );
    expect((byTestId("workspace-name-input") as HTMLInputElement).value).toBe(
      "Release night (edited)"
    );
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(true);

    click("workspace-save-btn");
    await flushAsync();
    expect(saveWorkspace).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="workspace-replace-confirm-cancel"]')).not.toBe(
      null
    );

    act(() => {
      (
        document.querySelector('[data-testid="workspace-replace-confirm-confirm"]') as HTMLElement
      ).click();
    });
    await flushAsync();
    expect(saveWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ws-1", name: "Release night (edited)" })
    );
  });

  it("cancelling the replace prompt saves nothing", async () => {
    await openCarriedDraftWithFailedLoad();
    click("workspace-save-btn");
    await flushAsync();
    act(() => {
      (
        document.querySelector('[data-testid="workspace-replace-confirm-cancel"]') as HTMLElement
      ).click();
    });
    await flushAsync();
    expect(saveWorkspace).not.toHaveBeenCalled();
  });
});
