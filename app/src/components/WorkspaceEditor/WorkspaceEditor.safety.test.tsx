/**
 * #6679: the workspace editor no longer loses work silently.
 * - Removing a group that holds tabs offers Undo; an empty group goes at once.
 * - A single group shows its chip, so "Main" can be renamed.
 * - Save with an empty name shows an inline error instead of saving
 *   "Untitled Workspace".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { expectInfoIcon, expectOwnStatusRow } from "@/test/editorFootStatus";
import { withTooltip } from "@/test/tooltip";
import { click, typeInto, byTestId } from "@/test/dirtyDismiss";
import { showUndoToast } from "@/utils/undoableDelete";
import type { WorkspaceDefinition } from "@/types/workspace";
import { WorkspaceEditor } from "./WorkspaceEditor";

const loaded = vi.hoisted(() => ({ workspace: null as WorkspaceDefinition | null }));

vi.mock("@/services/workspaceApi", () => ({
  loadWorkspace: vi.fn(() => Promise.resolve(loaded.workspace)),
}));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/utils/undoableDelete", () => ({ showUndoToast: vi.fn(() => "group-undo") }));

const withTabs = { type: "leaf" as const, tabs: [{ connectionRef: "local" }] };
const empty = { type: "leaf" as const, tabs: [] };

const TAB_ID = "tab-ws-edit";
let container: HTMLDivElement;
let root: Root;

setupConnectionsRegion();

async function render(workspaceId: string | null) {
  act(() => {
    root.render(withTooltip(<WorkspaceEditor tabId={TAB_ID} meta={{ workspaceId }} isVisible />));
  });
  await flushAsync();
}

const groupNames = () =>
  Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).map((t) => t.textContent);
const save = () => useAppStore.getState().saveWorkspaceToBackend as ReturnType<typeof vi.fn>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  loaded.workspace = null;
  vi.mocked(showUndoToast).mockClear();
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

describe("WorkspaceEditor — group removal undo (#6679)", () => {
  it("offers Undo for a group with tabs and puts it back in place", async () => {
    loaded.workspace = {
      id: "ws-1",
      name: "Ops",
      tabGroups: [
        { name: "Main", layout: withTabs },
        { name: "DB", layout: withTabs },
        { name: "Logs", layout: withTabs },
      ],
    };
    await render("ws-1");
    click("workspace-group-close-1");
    expect(groupNames()).toEqual(["Main", "Logs"]);
    expect(showUndoToast).toHaveBeenCalledWith(
      "Removed group “DB”",
      expect.objectContaining({ testId: "workspace-group-removed-toast" })
    );

    const { onUndo } = vi.mocked(showUndoToast).mock.calls[0][1];
    act(() => onUndo());
    expect(groupNames()).toEqual(["Main", "DB", "Logs"]);
    // The restored group is the active one again.
    expect(byTestId("workspace-group-tab-1")!.getAttribute("aria-selected")).toBe("true");
  });

  it("removes an empty group at once, without an Undo offer", async () => {
    loaded.workspace = {
      id: "ws-1",
      name: "Ops",
      tabGroups: [
        { name: "Main", layout: withTabs },
        { name: "Spare", layout: empty },
      ],
    };
    await render("ws-1");
    click("workspace-group-close-1");
    expect(groupNames()).toEqual(["Main"]);
    expect(showUndoToast).not.toHaveBeenCalled();
  });
});

describe("WorkspaceEditor — a single group can be renamed (#6679)", () => {
  it("shows the lone group's chip with a rename control and no remove button", async () => {
    await render(null);
    expect(groupNames()).toEqual(["Main"]);
    expect(byTestId("workspace-group-close-0")).toBeNull();

    click("workspace-group-rename");
    typeInto("workspace-group-rename-input-0", "Servers");
    act(() => {
      byTestId("workspace-group-rename-input-0")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    await flushAsync();
    expect(groupNames()).toEqual(["Servers"]);
  });
});

describe("WorkspaceEditor — empty name is caught before Save (#6679)", () => {
  it("shows an inline error on Name and does not save", async () => {
    await render(null);
    click("workspace-save-btn");
    await flushAsync();
    expect(save()).not.toHaveBeenCalled();
    const input = byTestId("workspace-name-input") as HTMLInputElement;
    expect(document.getElementById("ws-name-error")?.textContent).toContain(
      "Enter a name for the workspace."
    );
    expect(document.activeElement).toBe(input);

    // Typing a name clears the error, and Save then goes through with it.
    typeInto("workspace-name-input", "  Ops  ");
    expect(document.getElementById("ws-name-error")).toBeNull();
    click("workspace-save-btn");
    await flushAsync();
    expect(save()).toHaveBeenCalledWith(expect.objectContaining({ name: "Ops" }));
  });

  it("treats a whitespace-only name as empty", async () => {
    await render(null);
    typeInto("workspace-name-input", "   ");
    click("workspace-save-btn");
    await flushAsync();
    expect(save()).not.toHaveBeenCalled();
    expect(document.getElementById("ws-name-error")).not.toBeNull();
  });
});

describe("WorkspaceEditor — a taken name blocks Save (#8955)", () => {
  const others = [
    { id: "ws-1", name: "Ops", connectionCount: 1 },
    { id: "ws-2", name: "Production", connectionCount: 1 },
  ];
  const saveBtn = () => byTestId("workspace-save-btn")!;
  const nameError = () => document.getElementById("ws-name-error")?.textContent;

  it.each(["Production", "  production ", "PRODUCTION"])(
    "refuses %j with the reason on the field and beside Save",
    async (typed) => {
      useAppStore.setState({ workspaces: others });
      await render(null);
      typeInto("workspace-name-input", typed);
      const reason = `A workspace named “${typed.trim()}” already exists.`;
      // Shown on the field at once, and Save says it cannot save.
      expect(nameError()).toContain(reason);
      expect(saveBtn().getAttribute("aria-disabled")).toBe("true");

      click("workspace-save-btn");
      await flushAsync();
      expect(save()).not.toHaveBeenCalled();
      expect(byTestId("workspace-editor-note")?.textContent).toContain(
        `Not saved: Name: ${reason}`
      );
      // Its own row above the actions, with the info icon (#9713).
      expectOwnStatusRow(byTestId("workspace-editor-note"), byTestId("workspace-editor-actions"));
      expectInfoIcon(byTestId("workspace-editor-note"));
      expect(document.activeElement).toBe(byTestId("workspace-name-input"));
    }
  );

  it("saves once the name is free again", async () => {
    useAppStore.setState({ workspaces: others });
    await render(null);
    typeInto("workspace-name-input", "Production");
    typeInto("workspace-name-input", "Staging");
    expect(nameError()).toBeUndefined();
    expect(saveBtn().getAttribute("aria-disabled")).toBe("false");
    click("workspace-save-btn");
    await flushAsync();
    expect(save()).toHaveBeenCalledWith(expect.objectContaining({ name: "Staging" }));
  });

  it("keeps a workspace's own name, in any case", async () => {
    useAppStore.setState({ workspaces: others });
    loaded.workspace = { id: "ws-1", name: "Ops", tabGroups: [{ name: "Main", layout: empty }] };
    await render("ws-1");
    typeInto("workspace-name-input", "OPS");
    expect(nameError()).toBeUndefined();
    click("workspace-save-btn");
    await flushAsync();
    expect(save()).toHaveBeenCalledWith(expect.objectContaining({ id: "ws-1", name: "OPS" }));
  });
});
