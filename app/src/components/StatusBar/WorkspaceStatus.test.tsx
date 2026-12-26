/**
 * The active workspace in the status bar (#6523): its name, the settings it
 * overrides, and a menu that shows the Workspaces view or leaves it (#8543).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { WorkspaceStatus, workspaceOverrideSummary } from "./WorkspaceStatus";

let container: HTMLDivElement;
let root: Root;
const item = () => container.querySelector<HTMLButtonElement>('[data-testid="workspace-status"]');
const render = () => act(() => root.render(withTooltip(<WorkspaceStatus />)));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    workspaces: [{ id: "ws-1", name: "sshtest", connectionCount: 2 }],
    activeWorkspaceName: null,
    launchingWorkspaceId: null,
    sidebarView: "connections",
    sidebarCollapsed: false,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => setActiveWorkspaceLocal(null));
});

describe("workspaceOverrideSummary", () => {
  it("names the overridden settings in words", () => {
    expect(workspaceOverrideSummary(null)).toBeNull();
    expect(workspaceOverrideSummary({ id: "w", name: "w", settings: {} })).toBeNull();
    expect(
      workspaceOverrideSummary({ id: "w", name: "w", settings: { theme: "dark", fontSize: 14 } })
    ).toBe("theme, font size");
  });
});

describe("WorkspaceStatus (#6523)", () => {
  it("renders nothing while no workspace is active", () => {
    render();
    expect(item()).toBeNull();
  });

  it("shows the active workspace's name", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    expect(item()!.textContent).toBe("sshtest");
    expect(item()!.getAttribute("aria-label")).toBe(
      "Workspace “sshtest” is active. Click to show workspaces or leave it."
    );
  });

  it("says which settings the workspace overrides", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    act(() =>
      setActiveWorkspaceLocal({ id: "ws-1", name: "sshtest", settings: { theme: "light" } })
    );
    expect(item()!.textContent).toBe("sshtest· overrides theme");
    expect(item()!.getAttribute("aria-label")).toBe(
      "Workspace “sshtest” is active. It overrides theme. Click to show workspaces or leave it."
    );
  });

  it("disappears when the workspace stops being active", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    act(() => useAppStore.setState({ activeWorkspaceName: null }));
    expect(item()).toBeNull();
  });

  /** Open the item's menu as a keyboard user does and return it. */
  async function openMenu(): Promise<HTMLElement> {
    await act(async () => {
      item()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return document.querySelector<HTMLElement>('[data-testid="workspace-status-menu"]')!;
  }
  const menuItem = (testId: string) =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

  it("offers Show workspaces, Update and Leave workspace in its menu (#8543, #8956)", async () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    const menu = await openMenu();
    expect(menu).not.toBeNull();
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual([
      "Show workspaces",
      "Update “sshtest”",
      "Leave workspace",
    ]);
  });

  it("shows the Workspaces view from its menu", async () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    await openMenu();
    await act(async () => menuItem("workspace-status-show").click());
    expect(useAppStore.getState().sidebarView).toBe("workspaces");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    // A second time keeps it open rather than collapsing the sidebar.
    await openMenu();
    await act(async () => menuItem("workspace-status-show").click());
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("leaves the workspace from its menu (#8543)", async () => {
    const leaveWorkspace = vi.fn(() => Promise.resolve());
    useAppStore.setState({ activeWorkspaceName: "sshtest", leaveWorkspace });
    render();
    await openMenu();
    await act(async () => menuItem("workspace-status-leave").click());
    expect(leaveWorkspace).toHaveBeenCalledTimes(1);
  });

  it("carries a shrinking name label so the bar can shorten it (#6390)", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    expect(item()!.querySelector(".status-bar__label--shrink")!.textContent).toBe("sshtest");
  });
});

describe("WorkspaceStatus while a workspace launches (#9276)", () => {
  it("says which workspace is launching, with no workspace active yet", () => {
    useAppStore.setState({ launchingWorkspaceId: "ws-1" });
    render();
    const launching = container.querySelector('[data-testid="workspace-status-launching"]')!;
    expect(launching.textContent).toBe("Launching “sshtest”…");
    expect(launching.querySelector(".ui-spinner")).not.toBeNull();
  });

  it("says it in place of the old active workspace, and returns to it after", () => {
    useAppStore.setState({
      workspaces: [
        { id: "ws-1", name: "sshtest", connectionCount: 2 },
        { id: "ws-2", name: "prod", connectionCount: 1 },
      ],
      activeWorkspaceName: "sshtest",
      launchingWorkspaceId: "ws-2",
    });
    render();
    expect(item()).toBeNull();
    expect(container.querySelector('[data-testid="workspace-status-launching"]')!.textContent).toBe(
      "Launching “prod”…"
    );
    act(() => useAppStore.setState({ launchingWorkspaceId: null }));
    expect(container.querySelector('[data-testid="workspace-status-launching"]')).toBeNull();
    expect(item()!.textContent).toBe("sshtest");
  });
});
