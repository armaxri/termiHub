/**
 * The gear menu's "Move all tabs to window ▸" (#8698): shown while this window
 * holds tabs, it lists a new window and the open windows with the tab menu's
 * "Move to window ▸" rows, and moves every tab to the one picked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { WindowInfo } from "@/types/window";

const { listWindows } = vi.hoisted(() => ({
  listWindows: vi.fn(() => Promise.resolve([] as WindowInfo[])),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listWindows: () => listWindows(),
}));
vi.mock("@/services/quitApp", () => ({ quitApp: vi.fn() }));
vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));
vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => ({
    version: "0.3.0",
    gitHash: "abc1234",
    isDev: false,
    buildBranch: "main",
    buildCommitTime: null,
  }),
  loadAppInfo: vi.fn(),
}));

import { ActivityBar } from "./ActivityBar";

let container: HTMLDivElement;
let root: Root;
const moveAllTabsToWindow = vi.fn((_target: unknown) => Promise.resolve());

beforeEach(() => {
  vi.clearAllMocks();
  listWindows.mockResolvedValue([
    { label: "main", tabCount: 3, activeTabTitle: "build-server" },
    { label: "win-2", tabCount: 1, activeTabTitle: "bash" },
  ]);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    windowLabel: "win-2",
    moveAllTabsToWindow,
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function waitFor(id: string): Promise<void> {
  for (let i = 0; i < 20 && !item(id); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

async function openSettingsMenu(): Promise<void> {
  act(() => {
    root.render(withTooltip(<ActivityBar />));
  });
  const trigger = item("activity-bar-settings")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  await waitFor("settings-menu-new-window");
}

async function openSubmenu(): Promise<void> {
  const subTrigger = item("settings-menu-move-all-tabs")!;
  await act(async () => {
    subTrigger.focus();
    subTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await waitFor("settings-menu-move-all-tabs-submenu");
}

describe("gear menu Move all tabs to window (#8698)", () => {
  it("is hidden while this window holds no tab", async () => {
    await openSettingsMenu();
    expect(item("settings-menu-move-all-tabs")).toBeNull();
  });

  it("lists a new window and the open windows, this one disabled", async () => {
    useAppStore.getState().addTab("bash", "local");
    await openSettingsMenu();
    await openSubmenu();
    expect(item("settings-menu-move-all-tabs-new")?.textContent).toContain("New window");
    const main = item("settings-menu-move-all-tabs-main")!;
    expect(main.textContent).toContain("Main window");
    expect(main.textContent).toContain("build-server · 3 tabs");
    const current = item("settings-menu-move-all-tabs-win-2")!;
    expect(current.textContent).toContain("current");
    expect(current.getAttribute("aria-disabled")).toBe("true");
  });

  it("moves every tab to the window picked", async () => {
    useAppStore.getState().addTab("bash", "local");
    await openSettingsMenu();
    await openSubmenu();
    await act(async () => {
      item("settings-menu-move-all-tabs-main")!.click();
    });
    expect(moveAllTabsToWindow).toHaveBeenCalledWith({ kind: "existing", label: "main" });
  });

  it("moves every tab to a new window", async () => {
    useAppStore.getState().addTab("bash", "local");
    await openSettingsMenu();
    await openSubmenu();
    await act(async () => {
      item("settings-menu-move-all-tabs-new")!.click();
    });
    expect(moveAllTabsToWindow).toHaveBeenCalledWith({ kind: "new" });
  });
});
