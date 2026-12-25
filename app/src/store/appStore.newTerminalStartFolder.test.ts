/**
 * New terminal starts in the current terminal's folder (#8847): the store's
 * `addLocalShellTab` reads the active tab's known cwd (`tabCwds`, fed by OSC 7 /
 * OSC 9;9 and the backend's probe), Settings ▸ General ▸ New terminal starts
 * in, and the workspace's directory; "Open a terminal here" names a folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppSettings } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { collectLiveTabs } from "./layoutHelpers";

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

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

const recordSession = vi.fn(() => Promise.resolve());

import { useAppStore } from "./appStore";
import { __emitSettingsViewForTest, DEFAULT_SETTINGS_VIEW } from "./settingsBridge";
import {
  __resetActiveWorkspaceForTest,
  setActiveWorkspaceLocal,
} from "@/services/workspaceSettings";
import type { ActiveWorkspaceInfo } from "@/types/workspace";

let version = 1;
function useSettings(patch: Partial<AppSettings>): void {
  __emitSettingsViewForTest({ ...DEFAULT_SETTINGS_VIEW, ...patch }, ++version);
}

const tabOf = (id: string): TerminalTab | undefined =>
  collectLiveTabs(useAppStore.getState()).find((t) => t.id === id);

/** Open a first terminal and report `cwd` for it, as OSC 7 would. */
function currentTerminalIn(cwd: string, shell = "zsh"): string {
  const id = useAppStore.getState().addLocalShellTab({ shell: { shell } });
  useAppStore.getState().setTabCwd(id, cwd);
  return id;
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ defaultShell: "zsh", recordSession });
  recordSession.mockClear();
  useSettings({});
});

afterEach(() => {
  useSettings({});
  __resetActiveWorkspaceForTest();
});

describe("New terminal starts in the current terminal's folder (#8847)", () => {
  it("starts where the current local terminal is, by default", () => {
    currentTerminalIn("/work/project");
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({
      type: "local",
      config: { shell: "zsh", startingDirectory: "/work/project" },
    });
  });

  it("falls back to the shell's default while the folder is unknown", () => {
    useAppStore.getState().addLocalShellTab({ shell: { shell: "zsh" } });
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({ type: "local", config: { shell: "zsh" } });
  });

  it("starts in the home folder when Settings says so", () => {
    useSettings({ newTerminalStartFolder: "home" });
    currentTerminalIn("/work/project");
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({ type: "local", config: { shell: "zsh" } });
  });

  it("leaves the workspace's default directory first", () => {
    setActiveWorkspaceLocal({
      id: "ws",
      name: "Work",
      settings: { defaultWorkingDirectory: "/srv" },
    } as unknown as ActiveWorkspaceInfo);
    currentTerminalIn("/work/project");
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config.config.startingDirectory).toBeUndefined();
  });

  it("starts a chosen shell there too, but keeps the folder out of the history", () => {
    currentTerminalIn("/work/project");
    recordSession.mockClear();
    const id = useAppStore.getState().addLocalShellTab({ shell: { shell: "fish" } });
    expect(tabOf(id)?.config.config.startingDirectory).toBe("/work/project");
    expect(recordSession).toHaveBeenCalledWith("local", {
      type: "local",
      config: { shell: "fish" },
    });
  });

  it("starts a WSL default in the current WSL tab's Linux folder", () => {
    useSettings({ defaultShell: "wsl:Ubuntu" });
    currentTerminalIn("/home/u/src", "wsl:Ubuntu");
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({
      type: "wsl",
      config: { distribution: "Ubuntu", startingDirectory: "/home/u/src" },
    });
  });
});

describe("Open a terminal here (#8847)", () => {
  it("starts the new terminal in the named folder", () => {
    currentTerminalIn("/elsewhere");
    const id = useAppStore.getState().addLocalShellTab({ startingDirectory: "/data/logs" });
    expect(tabOf(id)?.config).toEqual({
      type: "local",
      config: { shell: "zsh", startingDirectory: "/data/logs" },
    });
  });

  it("hands a WSL default the folder in its /mnt/ form", () => {
    useSettings({ defaultShell: "wsl:Ubuntu" });
    const id = useAppStore.getState().addLocalShellTab({ startingDirectory: "C:\\Users\\u" });
    expect(tabOf(id)?.config.config.startingDirectory).toBe("/mnt/c/Users/u");
  });
});
