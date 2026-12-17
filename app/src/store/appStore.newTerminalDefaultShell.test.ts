/**
 * New terminal opens Settings ▸ Default shell (#7896): a detected shell, or
 * "Other shell…" with its path, passed to the local shell the way a saved
 * connection passes `customShellPath`.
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

import { useAppStore } from "./appStore";
import { __emitSettingsViewForTest, DEFAULT_SETTINGS_VIEW } from "./settingsBridge";

let version = 1;
function useSettings(patch: Partial<AppSettings>): void {
  __emitSettingsViewForTest({ ...DEFAULT_SETTINGS_VIEW, ...patch }, ++version);
}

const tabOf = (id: string): TerminalTab | undefined =>
  collectLiveTabs(useAppStore.getState()).find((t) => t.id === id);

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ defaultShell: "zsh" });
});

afterEach(() => {
  useSettings({});
});

describe("New terminal honours Settings ▸ Default shell (#7896)", () => {
  it("opens the platform default while Default shell is unset", () => {
    useSettings({});
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({ type: "local", config: { shell: "zsh" } });
  });

  it("opens the detected shell Settings names", () => {
    useSettings({ defaultShell: "fish" });
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({ type: "local", config: { shell: "fish" } });
    expect(tabOf(id)?.title).toBe("fish");
  });

  it("launches an Other shell… path as a custom shell, named after its program", () => {
    useSettings({ defaultShell: "custom", defaultCustomShellPath: "/opt/local/bin/tcsh" });
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({
      type: "local",
      config: { shell: "custom", customShellPath: "/opt/local/bin/tcsh" },
    });
    expect(tabOf(id)?.title).toBe("tcsh");
  });

  it("opens the platform default while Other shell… has no path yet", () => {
    useSettings({ defaultShell: "custom" });
    const id = useAppStore.getState().addLocalShellTab();
    expect(tabOf(id)?.config).toEqual({ type: "local", config: { shell: "zsh" } });
  });
});
