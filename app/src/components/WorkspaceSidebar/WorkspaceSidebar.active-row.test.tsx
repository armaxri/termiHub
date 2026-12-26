/**
 * Workspace actions that did something other than their label (#9152):
 *
 * - The active workspace's row offered Launch first and launched on
 *   double-click, so a harmless-looking gesture on "the workspace I'm in"
 *   ended every session to reopen the same tabs. It now offers Show tabs
 *   (menu, double-click, Enter) and an explicit "Revert to saved…".
 * - Switching workspaces always threw the open tabs away. "Open in new
 *   window" keeps them running, in the row menu and in the launch confirm,
 *   where it is the primary while live sessions would end.
 * - "Save current layout" was enabled in an empty window and saved a
 *   workspace with nothing to launch. It is disabled there, with the reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { seedLayoutState } from "@/test/layoutState";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { WorkspaceSummary } from "@/types/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const showOpenTabs = vi.fn(() => Promise.resolve());
vi.mock("@/services/showOpenTabs", () => ({ showOpenTabs: () => showOpenTabs() }));

import { getComposedLayout, useAppStore } from "@/store/appStore";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { openLayoutKey } from "@/utils/workspaceLayoutKey";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { ConfirmWorkspaceLaunchDialog } from "./ConfirmWorkspaceLaunchDialog";

const WORKSPACES: WorkspaceSummary[] = [
  { id: "ws-1", name: "sshtest", connectionCount: 2 },
  { id: "ws-2", name: "Production", connectionCount: 1 },
];

let container: HTMLDivElement;
let root: Root;
const launch = vi.fn(() => Promise.resolve());
const launchInNewWindow = vi.fn(() => Promise.resolve());

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** A live local terminal. */
function terminalTab(i: number): TerminalTab {
  return {
    id: `t${i}`,
    sessionId: `sess-${i}`,
    title: `tab ${i}`,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p1",
    isActive: i === 0,
  } as TerminalTab;
}

/** Seed one group holding `count` live terminals (none for an empty window). */
function seedTabs(count: number) {
  const tabs = Array.from({ length: count }, (_, i) => terminalTab(i));
  const leaf: LeafPanel = { type: "leaf", id: "p1", tabs, activeTabId: tabs[0]?.id ?? null };
  seedLayoutState({
    rootPanel: leaf,
    activePanelId: "p1",
    activeTabGroupId: "g1",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: leaf, activePanelId: "p1" }],
  });
}

/** Make "sshtest" the active workspace, its open tabs matching its saved layout. */
function activateUnchanged() {
  const state = useAppStore.getState();
  useAppStore.setState({
    activeWorkspaceName: "sshtest",
    activeWorkspaceBaseline: {
      id: "ws-1",
      key: openLayoutKey(
        getComposedLayout(state),
        currentConnectionsView().connections,
        state.tabColors
      ),
    },
  });
}

function render() {
  act(() =>
    root.render(
      withTooltip(
        <>
          <WorkspaceSidebar />
          <ConfirmWorkspaceLaunchDialog />
        </>
      )
    )
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function openRowMenu(id: string): Promise<string[]> {
  await act(async () => {
    q(`workspace-item-${id}`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flush();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (el) => el.textContent ?? ""
  );
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  useAppStore.setState({
    sidebarView: "workspaces",
    workspaces: WORKSPACES,
    launchWorkspace: launch as unknown as (id: string) => Promise<void>,
    launchWorkspaceInNewWindow: launchInNewWindow as unknown as (id: string) => Promise<void>,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the active workspace's row (#9152)", () => {
  it("offers Show tabs, not Launch, first in its menu", async () => {
    seedTabs(2);
    activateUnchanged();
    render();

    const items = await openRowMenu("ws-1");

    expect(items[0]).toContain("Show tabs");
    expect(items.some((text) => text.startsWith("Launch"))).toBe(false);
    expect(q("workspace-menu-launch-ws-1")).toBeNull();
    // Unchanged: there is nothing to revert to.
    expect(q("workspace-menu-revert-ws-1")).toBeNull();
    await act(async () => q("workspace-menu-show-tabs-ws-1")!.click());
    expect(showOpenTabs).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
  });

  it("shows its tabs on double-click and ends no session", async () => {
    seedTabs(2);
    activateUnchanged();
    render();

    await act(async () => {
      q("workspace-item-ws-1")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush();

    expect(showOpenTabs).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(getAllTabsAcrossGroupTrees().map((t) => t.sessionId)).toEqual(["sess-0", "sess-1"]);
  });

  it("does not launch it again from the palette or any other entry point", async () => {
    seedTabs(2);
    activateUnchanged();

    act(() => useAppStore.getState().requestLaunchWorkspace("ws-1"));
    await flush();

    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(showOpenTabs).toHaveBeenCalledTimes(1);
  });

  it("offers Revert to saved… once changed, and asks with explicit copy", async () => {
    seedTabs(2);
    activateUnchanged();
    // A tab closed since launch: the layout changed.
    seedTabs(1);
    render();

    await openRowMenu("ws-1");
    await act(async () => q("workspace-menu-revert-ws-1")!.click());
    await flush();

    expect(launch).not.toHaveBeenCalled();
    const dialog = q("confirm-launch-workspace-dialog")!;
    expect(dialog.textContent).toContain("Revert to saved?");
    expect(dialog.textContent).toContain("Reopen “sshtest” as saved. Ends 1 session.");
    expect(q("confirm-launch-workspace-new-window")).toBeNull();
    act(() => q("confirm-launch-workspace-confirm")!.click());
    expect(launch).toHaveBeenCalledWith("ws-1");
  });

  it("still launches another workspace", async () => {
    seedTabs(0);
    activateUnchanged();
    render();

    await act(async () => {
      q("workspace-item-ws-2")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush();

    expect(launch).toHaveBeenCalledWith("ws-2");
    expect(showOpenTabs).not.toHaveBeenCalled();
  });
});

describe("Open in new window (#9152)", () => {
  it("is in every workspace row's menu", async () => {
    seedTabs(1);
    render();

    await openRowMenu("ws-2");
    await act(async () => q("workspace-menu-new-window-ws-2")!.click());

    expect(launchInNewWindow).toHaveBeenCalledWith("ws-2");
    expect(launch).not.toHaveBeenCalled();
  });

  it("is the launch confirm's primary while sessions would end, and keeps them", async () => {
    seedTabs(2);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-2"));

    const confirm = q("confirm-launch-workspace-confirm")!;
    expect(confirm.textContent).toBe("Open in new window");
    // Replacing the layout is the red choice beside it.
    expect(q("confirm-launch-workspace-alternate")!.textContent).toBe("Launch");
    act(() => confirm.click());
    await flush();

    expect(launchInNewWindow).toHaveBeenCalledWith("ws-2");
    expect(launch).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWorkspaceLaunch).toBeNull();
    expect(getAllTabsAcrossGroupTrees().map((t) => t.sessionId)).toEqual(["sess-0", "sess-1"]);
  });

  it("leaves Launch one click away in the confirm", async () => {
    seedTabs(1);
    render();
    act(() => useAppStore.getState().requestLaunchWorkspace("ws-2"));

    act(() => q("confirm-launch-workspace-alternate")!.click());
    await flush();

    expect(launch).toHaveBeenCalledWith("ws-2");
    expect(launchInNewWindow).not.toHaveBeenCalled();
  });
});

describe("Save current layout in an empty window (#9152)", () => {
  // Its reason in the toolbar's "…" is pinned in WorkspaceSidebar.narrow.test.tsx.
  it("is disabled", () => {
    seedTabs(0);
    render();

    const save = q("workspace-save-current-btn") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it("is enabled once a tab is open", () => {
    seedTabs(1);
    render();

    expect((q("workspace-save-current-btn") as HTMLButtonElement).disabled).toBe(false);
  });

  it("stays disabled with only a Settings tab open, which a workspace never saves", () => {
    seedTabs(0);
    act(() => useAppStore.getState().openSettingsTab());
    render();

    expect(getAllTabsAcrossGroupTrees()).toHaveLength(1);
    expect((q("workspace-save-current-btn") as HTMLButtonElement).disabled).toBe(true);
  });
});
