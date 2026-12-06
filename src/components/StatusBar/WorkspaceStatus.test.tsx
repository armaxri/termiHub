/**
 * The active workspace in the status bar (#6523): its name, the settings it
 * overrides, and a click that shows the Workspaces view.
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
      'Workspace "sshtest" is active. Click to show workspaces.'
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
      'Workspace "sshtest" is active. It overrides theme. Click to show workspaces.'
    );
  });

  it("disappears when the workspace stops being active", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    act(() => useAppStore.setState({ activeWorkspaceName: null }));
    expect(item()).toBeNull();
  });

  it("shows the Workspaces view when clicked", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    act(() => item()!.click());
    expect(useAppStore.getState().sidebarView).toBe("workspaces");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    // A second click keeps it open rather than collapsing the sidebar.
    act(() => item()!.click());
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("carries a shrinking name label so the bar can shorten it (#6390)", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    render();
    expect(item()!.querySelector(".status-bar__label--shrink")!.textContent).toBe("sshtest");
  });
});
