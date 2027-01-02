/**
 * A key bound to a palette command (#9478) shows on every other way in to the
 * same command (#9777): the Connections "New ▾" menu, Leave workspace, the
 * notification bell and the Network tools' launcher rows. Unbound, they show
 * no key and keep their names.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { actionTitle } from "@/services/actionLabel";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import type { KeyCombo } from "@/types/keybindings";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { openConnectionsNewMenu } from "@/test/connectionsNewMenu";
import { connectionsNewAction } from "@/components/Sidebar/ConnectionsNewMenu";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { WorkspaceStatus } from "@/components/StatusBar/WorkspaceStatus";
import { NotificationBell } from "@/components/StatusBar/NotificationBell";
import { QuickAction } from "@/components/NetworkTools/NetworkQuickAction";

const COMBO: KeyCombo = { key: "k", ctrl: true, alt: true, shift: true };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  clearOverrides();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
  act(() => setActiveWorkspaceLocal(null));
});

const byTestId = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const shortcutOf = (testId: string) =>
  byTestId(testId)?.querySelector(".ui-menu__shortcut")?.textContent ?? null;

describe("Connections New ▾ ▸ New connection (#9777)", () => {
  function render() {
    const action = connectionsNewAction({
      onNewConnection: vi.fn(),
      onNewFolder: vi.fn(),
      onNewTerminal: vi.fn(),
      shellChoices: { choices: [], detection: "done", detectionError: null, wslUnreadable: null },
    });
    act(() =>
      root.render(
        withTooltip(<SidebarToolbar aria-label="Connection actions" actions={[action]} />)
      )
    );
  }

  it("shows the key bound to New connection…, under its menu name", async () => {
    setOverride("new-connection", COMBO);
    render();
    await openConnectionsNewMenu();
    expect(shortcutOf("connection-list-new-connection")).toBe(
      getActionAccelerator("new-connection")
    );
    expect(byTestId("connection-list-new-connection")?.textContent).toContain("New connection");
  });

  it("shows no key while none is bound", async () => {
    render();
    await openConnectionsNewMenu();
    expect(shortcutOf("connection-list-new-connection")).toBeNull();
  });
});

describe("Leave workspace (#9777)", () => {
  it("shows the bound key on the workspace menu's row", async () => {
    setOverride("leave-workspace", COMBO);
    useAppStore.setState({
      workspaces: [{ id: "ws-1", name: "ops", connectionCount: 0 }],
      activeWorkspaceName: "ops",
    });
    act(() => root.render(withTooltip(<WorkspaceStatus />)));
    await act(async () => {
      byTestId("workspace-status")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    expect(shortcutOf("workspace-status-leave")).toBe(getActionAccelerator("leave-workspace"));
    expect(byTestId("workspace-status-leave")?.textContent).toContain("Leave workspace");
  });
});

describe("the notification bell (#9777)", () => {
  it("shows the key bound to Recent notifications in its tooltip", () => {
    setOverride("recent-notifications", COMBO);
    act(() => root.render(withTooltip(<NotificationBell />)));
    const bell = byTestId("notification-bell");
    expect(tooltipOf(bell)).toBe(`${actionTitle("recent-notifications")} — click to open`);
    expect(tooltipOf(bell)).toContain(getActionAccelerator("recent-notifications")!);
    // The accessible name stays the name, without the key.
    expect(bell?.getAttribute("aria-label")).toBe("Recent notifications — click to open");
  });
});

describe("the Network tools' launcher rows (#9777)", () => {
  const render = () =>
    act(() => root.render(withTooltip(<QuickAction label="Ping host…" tool="ping" />)));

  it("shows the bound key in the row's tooltip", () => {
    setOverride("network-tool-ping", COMBO);
    render();
    const row = byTestId("network-quick-action-ping");
    expect(tooltipOf(row)).toBe(actionTitle("network-tool-ping"));
    expect(tooltipOf(row)).toContain(getActionAccelerator("network-tool-ping")!);
  });

  it("adds no tooltip while no key is bound", () => {
    render();
    expect(tooltipOf(byTestId("network-quick-action-ping"))).toBeNull();
  });
});
