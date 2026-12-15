/**
 * The gear menu's window items (#7187): Windows and Linux have no app menu, so
 * the gear menu ends with "New window" and "Quit termiHub". macOS keeps its
 * Cmd+Q app menu and gets only "New window".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";

const platform = vi.hoisted(() => ({ mac: false }));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => platform.mac,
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

import { quitApp } from "@/services/quitApp";
import { ActivityBar } from "./ActivityBar";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  platform.mac = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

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
  for (let i = 0; i < 20 && !item("settings-menu-new-window"); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

const menuIds = () =>
  [...document.querySelectorAll<HTMLElement>("[data-testid^='settings-menu-']")].map(
    (el) => el.dataset.testid
  );

describe("gear menu window items (#7187)", () => {
  it("ends with New window and Quit termiHub on Windows and Linux", async () => {
    await openSettingsMenu();
    expect(menuIds().slice(-2)).toEqual(["settings-menu-new-window", "settings-menu-quit"]);
    expect(item("settings-menu-quit")?.textContent).toContain("Quit termiHub");
    expect(item("settings-menu-new-window")?.textContent).toContain("New window");
  });

  it("opens a new window", async () => {
    const openNewWindow = vi.fn(() => Promise.resolve());
    useAppStore.setState({ openNewWindow });
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-new-window")!.click();
    });
    expect(openNewWindow).toHaveBeenCalledTimes(1);
  });

  it("quits every window through one decision", async () => {
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-quit")!.click();
    });
    expect(quitApp).toHaveBeenCalledTimes(1);
  });

  it("has no Quit on macOS, which keeps Cmd+Q in its app menu", async () => {
    platform.mac = true;
    await openSettingsMenu();
    expect(item("settings-menu-new-window")).not.toBeNull();
    expect(item("settings-menu-quit")).toBeNull();
  });
});
