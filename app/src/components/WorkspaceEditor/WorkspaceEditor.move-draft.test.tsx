/**
 * "Move tabs" carries a dirty workspace editor's unsaved values to another
 * window (#4500): the editor mounted for the moved tab shows them and is
 * dirty, and nothing is saved on the way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { typeInto, typeIntoElement, byTestId } from "@/test/dirtyDismiss";
import {
  expectSecretStaysInMemory,
  hydrateInDestination,
  moveTabs,
  seedSingleTab,
} from "@/test/formDraftMove";
import {
  clearEditorBuffers,
  readFormDraft,
  readFormDraftInWindow,
  stashCarriedFormDraft,
} from "@/utils/editorBufferRegistry";
import type { TerminalTab } from "@/types/terminal";
import type { WorkspaceDefinition } from "@/types/workspace";
import { WorkspaceEditor } from "./WorkspaceEditor";

const WORKSPACE: WorkspaceDefinition = {
  id: "ws-1",
  name: "Ops",
  description: "on-call",
  tabGroups: [{ name: "Main", layout: { type: "leaf", tabs: [{ connectionRef: "local" }] } }],
};

vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: vi.fn(() => Promise.resolve(WORKSPACE)),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

setupConnectionsRegion();

function editorTab(workspaceId: string | null): TerminalTab {
  return {
    id: "tab-src",
    sessionId: null,
    title: workspaceId ? "Edit: Ops" : "New workspace",
    connectionType: "local",
    contentType: "workspace-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    workspaceEditorMeta: { workspaceId },
  };
}

/** `parent` is the element the editor renders under: a new one re-mounts it (#9227). */
async function render(tabId: string, workspaceId: string | null, parent = "panel-1") {
  act(() => {
    root.render(
      withTooltip(
        <div key={parent}>
          <WorkspaceEditor key={tabId} tabId={tabId} meta={{ workspaceId }} isVisible={true} />
        </div>
      )
    );
  });
  await flushAsync();
}

/** The in-panel editor, plus the zoom overlay's editor while `zoomed` (#9250). */
async function renderZoom(tabId: string, workspaceId: string | null, zoomed: boolean) {
  const editor = (
    <WorkspaceEditor key={tabId} tabId={tabId} meta={{ workspaceId }} isVisible={true} />
  );
  act(() => {
    root.render(
      withTooltip(
        <>
          <div key="panel-1" data-testid="in-panel">
            {editor}
          </div>
          {zoomed && (
            <div key="zoom" data-testid="zoom-overlay">
              {editor}
            </div>
          )}
        </>
      )
    );
  });
  await flushAsync();
}

const nameIn = (scope: string) =>
  container.querySelector<HTMLInputElement>(
    `[data-testid="${scope}"] [data-testid="workspace-name-input"]`
  )!;

const nameValue = () => (byTestId("workspace-name-input") as HTMLInputElement).value;

async function moveToDestination(workspaceId: string | null): Promise<string> {
  const record = await moveTabs();
  expect(record.tab.editorDirty).toBe(true);
  expect(record.tab.formDraft?.kind).toBe("workspace-editor");
  act(() => root.unmount());
  root = createRoot(container);
  const newTabId = hydrateInDestination(record, "panel-dst");
  await render(newTabId, workspaceId);
  return newTabId;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearEditorBuffers();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    saveWorkspaceToBackend: vi.fn(() => Promise.resolve()),
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("WorkspaceEditor — Move tabs carries the unsaved draft (#4500)", () => {
  it("a dirty saved workspace reappears dirty with its edits in the target window", async () => {
    seedSingleTab(editorTab("ws-1"));
    await render("tab-src", "ws-1");
    typeInto("workspace-name-input", "Ops (night)");

    const newTabId = await moveToDestination("ws-1");

    expect(nameValue()).toBe("Ops (night)");
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(true);
    expect(useAppStore.getState().saveWorkspaceToBackend).not.toHaveBeenCalled();
    // The baseline is still the saved workspace: reverting is clean again.
    typeInto("workspace-name-input", "Ops");
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(false);
  });

  it("a dirty new workspace reappears dirty with its values", async () => {
    seedSingleTab(editorTab(null));
    await render("tab-src", null);
    typeInto("workspace-name-input", "Scratch");

    const newTabId = await moveToDestination(null);

    expect(nameValue()).toBe("Scratch");
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(true);
  });
});

describe("WorkspaceEditor — a re-mount in the same window keeps the draft (#9227)", () => {
  it("keeps the unsaved edits and the unsaved mark when the tab is split or moved", async () => {
    seedSingleTab(editorTab("ws-1"));
    await render("tab-src", "ws-1");
    typeInto("workspace-name-input", "Ops (night)");

    await render("tab-src", "ws-1", "panel-2");

    expect(nameValue()).toBe("Ops (night)");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    expect(useAppStore.getState().saveWorkspaceToBackend).not.toHaveBeenCalled();
    typeInto("workspace-name-input", "Ops");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(false);
  });
});

describe("WorkspaceEditor — maximize and typed secrets (#9250)", () => {
  it("keeps the edits made while maximized after Restore, with the right unsaved mark", async () => {
    seedSingleTab(editorTab("ws-1"));
    await renderZoom("tab-src", "ws-1", false);
    await renderZoom("tab-src", "ws-1", true);
    typeIntoElement(nameIn("zoom-overlay"), "Ops (night)");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

    await renderZoom("tab-src", "ws-1", false);

    expect(nameIn("in-panel").value).toBe("Ops (night)");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    typeIntoElement(nameIn("in-panel"), "Ops");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(false);
    expect(useAppStore.getState().saveWorkspaceToBackend).not.toHaveBeenCalled();
  });

  it("keeps an inline connection's password across a split, never in a moved draft", async () => {
    const SECRET = "ws-inl1ne-pw";
    seedSingleTab(editorTab(null));
    // The draft an earlier in-window re-mount kept: an inline SSH tab with a
    // typed password.
    stashCarriedFormDraft("tab-src", {
      kind: "workspace-editor",
      values: {
        name: "Scratch",
        description: "",
        tabGroupDefs: [
          {
            name: "Main",
            layout: {
              type: "leaf",
              tabs: [{ inlineConfig: { type: "ssh", config: { host: "h", password: SECRET } } }],
            },
          },
        ],
        settings: {},
        activeGroupIndex: 0,
      },
    });
    await render("tab-src", null);
    await render("tab-src", null, "panel-2");

    expect(nameValue()).toBe("Scratch");
    expect(JSON.stringify(readFormDraftInWindow("tab-src"))).toContain(SECRET);
    expect(JSON.stringify(readFormDraft("tab-src"))).not.toContain(SECRET);
    expectSecretStaysInMemory(SECRET);

    const record = await moveTabs();
    expect(record.tab.editorDirty).toBe(true);
    expect(JSON.stringify(record)).not.toContain(SECRET);
    expectSecretStaysInMemory(SECRET);
  });
});
