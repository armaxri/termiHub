/**
 * Regression tests for #4314: the workspace editor reports its unsaved
 * state through `setEditorDirty`, so the tab-bar close guard covers it, and its
 * Cancel button goes through the shared unsaved-changes prompt instead of
 * closing the tab straight away. A clean editor still closes at once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { toast } from "@/components/ui";
import { click, typeInto, unsavedPromptOpen, byTestId } from "@/test/dirtyDismiss";
import type { WorkspaceDefinition } from "@/types/workspace";
import { WorkspaceEditor } from "./WorkspaceEditor";

const WORKSPACE: WorkspaceDefinition = {
  id: "ws-1",
  name: "Ops",
  tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [{ connectionRef: "local" }] } }],
};

vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: vi.fn(() => Promise.resolve(WORKSPACE)),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-ws-edit";
const PANEL_ID = "panel-ws";

let container: HTMLDivElement;
let root: Root;

setupConnectionsRegion();

async function render(workspaceId: string | null, isVisible = true) {
  act(() => {
    root.render(
      withTooltip(<WorkspaceEditor tabId={TAB_ID} meta={{ workspaceId }} isVisible={isVisible} />)
    );
  });
  await flushAsync();
}

const closeTab = () => useAppStore.getState().closeTab as ReturnType<typeof vi.fn>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    saveWorkspaceToBackend: vi.fn(() => Promise.resolve()),
    closeTab: vi.fn(),
  });
  seedLayoutState({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rootPanel: { type: "leaf", id: PANEL_ID, tabs: [{ id: TAB_ID }] } as any,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("WorkspaceEditor — unsaved changes", () => {
  it("a loaded workspace starts clean and turns dirty on an edit", async () => {
    await render("ws-1");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBeFalsy();
    typeInto("workspace-name-input", "Ops 2");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("Cancel on a dirty editor asks before discarding", async () => {
    await render("ws-1");
    typeInto("workspace-name-input", "Ops 2");
    click("workspace-cancel-btn");
    await flushAsync();
    expect(closeTab()).not.toHaveBeenCalled();
    expect(unsavedPromptOpen()).toBe(true);
    expect(byTestId("unsaved-changes-message")!.textContent).toContain("“Ops 2”");
  });

  it("Discard changes on the prompt closes the tab without saving", async () => {
    await render("ws-1");
    typeInto("workspace-name-input", "Ops 2");
    click("workspace-cancel-btn");
    await flushAsync();
    click("unsaved-changes-just-close");
    expect(closeTab()).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
    expect(useAppStore.getState().saveWorkspaceToBackend).not.toHaveBeenCalled();
  });

  it("a clean editor closes on Cancel without asking", async () => {
    await render(null);
    click("workspace-cancel-btn");
    await flushAsync();
    expect(closeTab()).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
    expect(unsavedPromptOpen()).toBe(false);
  });

  it("answers a tab-bar close request even while hidden", async () => {
    await render("ws-1");
    typeInto("workspace-name-input", "Ops 2");
    await render("ws-1", false);
    act(() => useAppStore.getState().setPendingCloseRequest({ tabId: TAB_ID, panelId: PANEL_ID }));
    expect(unsavedPromptOpen()).toBe(true);
  });
});

/**
 * Dirty and unsaveable (#8893): Save and close on a workspace without a name
 * used to raise an error toast while the prompt stayed up. The prompt now says
 * what is still needed, as the connection editor's does (#8886), and Save and
 * close leaves it for the name field.
 */
describe("WorkspaceEditor — unsaved-changes prompt without a name", () => {
  /** Frame callbacks, run by {@link settle} once the prompt has closed. */
  let frames: FrameRequestCallback[] = [];

  /** Let the prompt unmount, then run the next frame, where focus moves. */
  async function settle() {
    await flushAsync();
    act(() => {
      const queued = frames;
      frames = [];
      queued.forEach((cb) => cb(0));
    });
    await flushAsync();
  }

  beforeEach(() => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Clear the name (dirty and unsaveable), then ask to close. */
  async function askWithoutName() {
    await render("ws-1");
    typeInto("workspace-name-input", "");
    click("workspace-cancel-btn");
    await flushAsync();
    expect(unsavedPromptOpen()).toBe(true);
  }

  it("names what is still needed and marks Save and close unavailable", async () => {
    await askWithoutName();
    const blocked = byTestId("unsaved-changes-save-blocked");
    expect(blocked?.textContent).toBe("Still needed: a name");
    expect(byTestId("unsaved-changes-still-needed-name")).not.toBeNull();
    const saveAndClose = byTestId("unsaved-changes-save-and-close")!;
    expect(saveAndClose.getAttribute("aria-disabled")).toBe("true");
    expect(saveAndClose.getAttribute("aria-describedby")).toBe(blocked?.id);
  });

  it("Save and close leaves the prompt, focuses the name and keeps the tab", async () => {
    const toastError = vi.spyOn(toast, "error");
    await askWithoutName();
    await act(async () => byTestId("unsaved-changes-save-and-close")!.click());
    await settle();
    expect(unsavedPromptOpen()).toBe(false);
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(closeTab()).not.toHaveBeenCalled();
    expect(useAppStore.getState().saveWorkspaceToBackend).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byTestId("workspace-name-input"));
    expect(container.textContent).toContain("Enter a name for the workspace.");
  });

  it("a Still needed link in the prompt leaves it and goes to the name", async () => {
    await askWithoutName();
    click("unsaved-changes-still-needed-name");
    await settle();
    expect(unsavedPromptOpen()).toBe(false);
    expect(closeTab()).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byTestId("workspace-name-input"));
  });

  it("a saveable dirty form shows no blocker", async () => {
    await render("ws-1");
    typeInto("workspace-name-input", "Ops 2");
    click("workspace-cancel-btn");
    await flushAsync();
    expect(byTestId("unsaved-changes-save-blocked")).toBeNull();
    expect(byTestId("unsaved-changes-save-and-close")!.hasAttribute("aria-disabled")).toBe(false);
  });
});
