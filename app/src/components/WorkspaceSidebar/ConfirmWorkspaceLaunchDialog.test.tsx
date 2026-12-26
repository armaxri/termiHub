/**
 * Regression tests for #4306.
 *
 * The live-session confirm used to live only in the workspace sidebar, so
 * the command palette and a forwarded `--workspace` launched straight into
 * `teardownAllSessions`. The check now sits in one store entry point,
 * `requestLaunchWorkspace`, whose pending request is rendered by the app-level
 * ConfirmWorkspaceLaunchDialog. These tests pin that entry point and dialog:
 * prompt when sessions are live, launch directly when none are, cancel keeps
 * everything, confirm launches.
 *
 * #8542: the guard used to count only tabs with a live session, so launching
 * over an unsaved editor discarded it without a word. It now asks whenever an
 * editor holds unsaved changes too, names them, and offers "Save layout first".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { WorkspaceSummary } from "@/types/workspace";
import { seedLayoutState } from "@/test/layoutState";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import type { AppState } from "@/store/appStore";
import { ConfirmWorkspaceLaunchDialog } from "./ConfirmWorkspaceLaunchDialog";

let container: HTMLDivElement;
let root: Root;
let launch: ReturnType<typeof vi.fn>;
type AppStateSave = AppState["saveCurrentAsWorkspace"];

const workspaces: WorkspaceSummary[] = [{ id: "ws-1", name: "Dev Setup", connectionCount: 2 }];

/** A terminal tab with session `sessionId`. */
function terminalTab(i: number, sessionId: string): TerminalTab {
  return {
    id: `t${i}`,
    sessionId,
    title: `tab ${i}`,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p1",
    isActive: i === 0,
  } as TerminalTab;
}

/** A file editor tab titled `title`, without a session. */
function editorTab(id: string, title: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title,
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "p1",
    isActive: false,
  } as TerminalTab;
}

/** Seed one group whose leaf holds terminals with the given session ids. */
function seedTabs(sessionIds: string[], extra: TerminalTab[] = []) {
  const tabs = [...sessionIds.map((sessionId, i) => terminalTab(i, sessionId)), ...extra];
  const leaf: LeafPanel = { type: "leaf", id: "p1", tabs, activeTabId: tabs[0]?.id ?? null };
  seedLayoutState({
    rootPanel: leaf,
    activePanelId: "p1",
    activeTabGroupId: "g1",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: leaf, activePanelId: "p1" }],
  });
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const qa = (testId: string) => document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`);

function render() {
  act(() => root.render(<ConfirmWorkspaceLaunchDialog />));
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  launch = vi.fn(() => Promise.resolve());
  useAppStore.setState({
    workspaces,
    launchWorkspace: launch as unknown as (id: string) => Promise<void>,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("requestLaunchWorkspace + ConfirmWorkspaceLaunchDialog", () => {
  it("renders nothing when no launch is pending", () => {
    render();
    expect(q("confirm-launch-workspace-dialog")).toBeNull();
  });

  it("prompts instead of launching when sessions are live", () => {
    seedTabs(["sess-a", "sess-b"]);
    render();

    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toMatchObject({
      id: "ws-1",
      name: "Dev Setup",
      loss: { liveCount: 2, runningCount: 0, rows: { editors: [] } },
    });
    // The shared loss list names each session that ends (#9148).
    expect(qa("close-loss-session-row")).toHaveLength(2);
  });

  it("launches directly with no prompt when nothing would be lost", () => {
    // A saved editor: no session, no unsaved changes.
    seedTabs([], [editorTab("e1", "notes.md")]);
    render();

    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    expect(launch).toHaveBeenCalledWith("ws-1");
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(q("confirm-launch-workspace-dialog")).toBeNull();
  });

  it("cancel keeps the current sessions and does not launch", () => {
    seedTabs(["sess-a"]);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    act(() => q("confirm-launch-workspace-cancel")!.click());

    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(q("confirm-launch-workspace-dialog")).toBeNull();
  });

  it("Launch, beside Open in new window, launches the workspace (#9152)", () => {
    seedTabs(["sess-a"]);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    act(() => q("confirm-launch-workspace-alternate")!.click());

    expect(launch).toHaveBeenCalledWith("ws-1");
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
  });

  it("asks before discarding an unsaved editor and names it (#8542)", () => {
    seedTabs([], [editorTab("e1", "notes.md")]);
    useAppStore.getState().setEditorDirty("e1", true);
    render();

    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch?.loss).toEqual({
      liveCount: 0,
      runningCount: 0,
      rows: { sessions: [], editors: [{ tabId: "e1", title: "notes.md" }] },
    });
    const dialog = q("confirm-launch-workspace-dialog");
    expect(dialog?.textContent).toContain("Discard unsaved changes?");
    expect(dialog?.textContent).toContain(
      "Launching “Dev Setup” replaces your current layout and loses what's marked below."
    );
    expect(q("close-loss-editor-row")?.textContent).toContain("notes.md");
  });

  it("cancelling over an unsaved editor discards nothing (#8542)", () => {
    seedTabs([], [editorTab("e1", "notes.md")]);
    useAppStore.getState().setEditorDirty("e1", true);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    act(() => q("confirm-launch-workspace-cancel")!.click());

    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().editorDirtyTabs["e1"]).toBe(true);
    expect(getAllTabsAcrossGroupTrees().map((t) => t.title)).toEqual(["notes.md"]);
  });

  it("names both the live sessions and the unsaved editors (#8542)", () => {
    seedTabs(["sess-a", "sess-b"], [editorTab("e1", "notes.md")]);
    useAppStore.getState().setEditorDirty("e1", true);
    render();

    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    const dialog = q("confirm-launch-workspace-dialog");
    expect(dialog?.textContent).toContain("End sessions and discard changes?");
    expect(qa("close-loss-session-row")).toHaveLength(2);
    expect(q("close-loss-editor-row")?.textContent).toContain("notes.md");
  });

  it("offers Save layout first, which launches once the layout is saved (#8542)", async () => {
    const save = vi.fn((name: string) =>
      Promise.resolve({ id: "ws-new", name, tabCount: 1, skippedTabs: [] })
    );
    useAppStore.setState({
      saveCurrentAsWorkspace: save as unknown as AppStateSave,
    });
    seedTabs([], [editorTab("e1", "notes.md")]);
    useAppStore.getState().setEditorDirty("e1", true);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));

    act(() => q("confirm-launch-workspace-save-layout")!.click());

    // The confirm steps aside for the save dialog.
    expect(q("confirm-launch-workspace-dialog")).toBeNull();
    expect(q("save-workspace-dialog")).not.toBeNull();
    const input = document.querySelector<HTMLInputElement>('[data-testid="save-workspace-name"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Before launch");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      q("save-workspace-confirm")!.click();
      await Promise.resolve();
    });

    expect(save).toHaveBeenCalledWith("Before launch", "all", undefined, undefined);
    expect(launch).toHaveBeenCalledWith("ws-1");
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
  });

  it("cancelling the save comes back to the launch confirm (#8542)", () => {
    seedTabs(["sess-a"]);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));
    act(() => q("confirm-launch-workspace-save-layout")!.click());

    const cancel = Array.from(q("save-workspace-dialog")!.querySelectorAll("button")).find(
      (b) => b.textContent === "Cancel"
    )!;
    act(() => cancel.click());

    expect(q("save-workspace-dialog")).toBeNull();
    expect(q("confirm-launch-workspace-dialog")).not.toBeNull();
    expect(launch).not.toHaveBeenCalled();
  });
});
