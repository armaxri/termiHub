/**
 * Window chrome (#7187, #8681, #9053): on every platform the native title bar
 * follows the app theme; on every platform the window title names the active tab or
 * workspace, live, plus the window's name once more than one window is open.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const platform = vi.hoisted(() => ({ mac: false }));
const windowInfo = vi.hoisted(() => ({ label: "main", name: "Main window", count: 1 }));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => platform.mac,
}));
vi.mock("@/hooks/useWindowInfo", () => ({
  useWindowInfo: () => windowInfo,
}));
vi.mock("@/services/api", () => ({
  setWindowAppearance: vi.fn(() => Promise.resolve()),
  setWindowTitle: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({ version: "1", externalConnectionFiles: [], powerMonitoringEnabled: true })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

import { setWindowAppearance, setWindowTitle } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { applyTheme, dispose } from "@/themes/engine";
import { useWindowChrome } from "./useWindowChrome";

function Probe() {
  useWindowChrome();
  return null;
}

let root: Root | null = null;

function mount(): void {
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<Probe />));
}

beforeEach(() => {
  vi.clearAllMocks();
  platform.mac = false;
  Object.assign(windowInfo, { label: "main", name: "Main window", count: 1 });
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ defaultShell: "zsh", activeWorkspaceName: null });
  applyTheme("dark");
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  dispose();
});

describe("useWindowChrome (#7187)", () => {
  it("gives the title bar the app theme, and follows theme changes", () => {
    mount();
    expect(setWindowAppearance).toHaveBeenLastCalledWith("dark", "#0f1117");

    act(() => applyTheme("light"));
    expect(setWindowAppearance).toHaveBeenLastCalledWith("light", "#ffffff");
  });

  it("lets the title bar follow the OS for the System theme", () => {
    mount();
    act(() => applyTheme("system"));
    const [scheme] = vi.mocked(setWindowAppearance).mock.lastCall!;
    expect(scheme).toBeNull();
  });

  it("does not resend an unchanged appearance", () => {
    mount();
    act(() => applyTheme("dark"));
    expect(setWindowAppearance).toHaveBeenCalledTimes(1);
  });

  it("titles the window after the active tab, then the workspace, live", () => {
    act(() => useAppStore.setState({ activeWorkspaceName: "Prod" }));
    mount();
    expect(setWindowTitle).toHaveBeenLastCalledWith("Prod — termiHub");

    act(() => {
      useAppStore.getState().addLocalShellTab();
    });
    expect(setWindowTitle).toHaveBeenLastCalledWith("Zsh — termiHub");

    act(() => {
      useAppStore.getState().addLocalShellTab();
    });
    expect(setWindowTitle).toHaveBeenLastCalledWith("Zsh 2 — termiHub");
  });

  it("adds the window name once more than one window is open (#8681)", () => {
    Object.assign(windowInfo, { label: "win-2", name: "Window 2", count: 2 });
    mount();
    expect(setWindowTitle).toHaveBeenLastCalledWith("Window 2 — termiHub");

    act(() => {
      useAppStore.getState().addLocalShellTab();
    });
    expect(setWindowTitle).toHaveBeenLastCalledWith("Zsh — Window 2 — termiHub");
  });

  it("themes the macOS title bar too and still titles the window (#9053, #8681)", () => {
    platform.mac = true;
    Object.assign(windowInfo, { label: "win-3", name: "Window 3", count: 3 });
    mount();
    expect(setWindowAppearance).toHaveBeenLastCalledWith("dark", "#0f1117");
    act(() => applyTheme("light"));
    expect(setWindowAppearance).toHaveBeenLastCalledWith("light", "#ffffff");
    act(() => applyTheme("solarized-light"));
    expect(setWindowAppearance).toHaveBeenLastCalledWith("light", "#fdf6e3");
    act(() => applyTheme("high-contrast-light"));
    expect(setWindowAppearance).toHaveBeenLastCalledWith("light", "#ffffff");
    expect(setWindowTitle).toHaveBeenLastCalledWith("Window 3 — termiHub");
  });

  it("lets the macOS title bar follow the OS for the System theme (#9053)", () => {
    platform.mac = true;
    mount();
    act(() => applyTheme("system"));
    expect(setWindowAppearance).toHaveBeenLastCalledWith(null, expect.any(String));
  });
});
