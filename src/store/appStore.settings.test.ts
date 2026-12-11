import type { AppSettings } from "@/types/connection";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TerminalTab, LeafPanel } from "@/types/terminal";

// Mock service modules before importing the store
vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(async (doc: AppSettings) =>
    (await import("@/test/savedSettingsFold")).fakeSaveSettings(doc)
  ),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

const mockSessionMonitoringClose = vi.fn((_sessionId: string) => Promise.resolve());
const mockSftpClose = vi.fn((_sessionId: string) => Promise.resolve());

const mockApplyTheme = vi.fn<(setting: string | undefined) => void>();
const mockOnThemeChange = vi.fn<(callback: () => void) => () => void>(() => vi.fn());

vi.mock("@/themes", () => ({
  applyTheme: (setting: string | undefined) => mockApplyTheme(setting),
  onThemeChange: (callback: () => void) => mockOnThemeChange(callback),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: (sessionId: string) => mockSftpClose(sessionId),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  sessionMonitoringClose: (sessionId: string) => mockSessionMonitoringClose(sessionId),
}));

// #3517: the active workspace is read at startup before the first theme apply.
const mockGetActiveWorkspace = vi.fn<() => Promise<ActiveWorkspaceInfo | null>>(() =>
  Promise.resolve(null)
);
vi.mock("@/services/workspaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workspaceApi")>()),
  getActiveWorkspace: () => mockGetActiveWorkspace(),
}));

import { useAppStore } from "./appStore";
import type { ActiveWorkspaceInfo } from "@/types/workspace";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { currentSettingsView } from "./settingsBridge";
import { ensureMonitorsSubscribed } from "./systemMonitorBridge";
import {
  fakeMonitor,
  installMonitorHarness,
  monitorsView,
  type FakeMonitorTransport,
} from "@/test/systemMonitorHarness";
import { seedSettings, setupSettingsRegion, settingsDoc } from "@/test/settingsRegionTestHarness";
import { flushMacrotask } from "@/test/flushAsync";

let transport: FakeMonitorTransport;
let teardownMonitors: () => void;

/**
 * Seed the authoritative `system-monitors` region with one live monitor keyed by
 * its owning session id (#2224 — monitor state no longer lives in `appStore`).
 */
async function seedMonitor(sessionId: string, host: string): Promise<void> {
  await ensureMonitorsSubscribed();
  transport.seed(monitorsView([fakeMonitor(sessionId, { host, monitorSessionId: sessionId })]));
  await flushMacrotask();
}

describe("appStore — settings toggles", () => {
  // The persisted settings document is region-authoritative (#2404): seed the
  // `settings` region, not an `appStore` slice, and read it back via the projection.
  setupSettingsRegion();

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    ({ transport, teardown: teardownMonitors } = installMonitorHarness());
  });

  afterEach(() => {
    teardownMonitors();
  });

  it("disabling power monitoring disconnects active monitoring session", async () => {
    // Set up connected monitoring state in the authoritative region.
    await seedMonitor("mon-1", "pi@pi.local:22");
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: true }));

    expect(currentSettingsView().powerMonitoringEnabled).toBe(false);
    expect(mockSessionMonitoringClose).toHaveBeenCalledWith("mon-1");
  });

  it("disabling file browser switches sidebar from files to connections", async () => {
    // Files sidebar view is open when the file browser is turned off.
    useAppStore.setState({ sidebarView: "files" });
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: false }));

    const state = layoutState();
    expect(currentSettingsView().fileBrowserEnabled).toBe(false);
    expect(state.sidebarView).toBe("connections");
  });

  it("disabling one feature does not affect the other", async () => {
    await seedMonitor("mon-1", "pi@pi.local:22");
    useAppStore.setState({ sidebarView: "files" });
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    // Disable only power monitoring
    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: true }));

    const state = layoutState();
    // Monitoring disconnected via the backend close command.
    expect(mockSessionMonitoringClose).toHaveBeenCalledWith("mon-1");
    // File browser untouched: the files sidebar stays open.
    expect(state.sidebarView).toBe("files");
  });

  it("does not disconnect when feature was already disabled", async () => {
    seedSettings({ powerMonitoringEnabled: false, fileBrowserEnabled: false });

    // Re-save with same disabled values — no side effects
    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: false }));

    expect(mockSessionMonitoringClose).not.toHaveBeenCalled();
    expect(mockSftpClose).not.toHaveBeenCalled();
  });

  /** Helper: create a panel with an SSH tab that has per-connection overrides. */
  function sshTabPanel(overrides: { enableMonitoring?: boolean; enableFileBrowser?: boolean }): {
    rootPanel: LeafPanel;
    activePanelId: string;
  } {
    const tab: TerminalTab = {
      id: "tab-1",
      sessionId: "sess-1",
      title: "SSH",
      connectionType: "ssh",
      contentType: "terminal",
      config: {
        type: "ssh",
        config: {
          host: "pi.local",
          port: 22,
          username: "pi",
          authMethod: "password" as const,
          ...overrides,
        },
      },
      panelId: "panel-1",
      isActive: true,
    };
    const panel: LeafPanel = {
      type: "leaf",
      id: "panel-1",
      tabs: [tab],
      activeTabId: "tab-1",
    };
    return { rootPanel: panel, activePanelId: "panel-1" };
  }

  it("disabling global monitoring keeps session when active tab has explicit enableMonitoring=true", async () => {
    await seedMonitor("mon-1", "pi@pi.local:22");
    seedLayoutState(sshTabPanel({ enableMonitoring: true }));
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: true }));

    // Monitoring should NOT be disconnected — the active tab has an explicit override
    expect(mockSessionMonitoringClose).not.toHaveBeenCalled();
  });

  it("disabling global file browser keeps the files sidebar when active tab has explicit enableFileBrowser=true", async () => {
    useAppStore.setState({ sidebarView: "files" });
    seedLayoutState(sshTabPanel({ enableFileBrowser: true }));
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: false }));

    // Sidebar should NOT switch away — the active tab has an explicit override.
    expect(useAppStore.getState().sidebarView).toBe("files");
  });

  it("disabling global monitoring disconnects when active tab uses default (no override)", async () => {
    await seedMonitor("mon-1", "pi@pi.local:22");
    seedLayoutState(sshTabPanel({})); // No per-connection override
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true });

    await useAppStore
      .getState()
      .updateSettings(settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: true }));

    // Should disconnect because the active tab inherits the global default
    expect(mockSessionMonitoringClose).toHaveBeenCalledWith("mon-1");
  });

  /** A panel with one local shell tab, optionally with its own enableMonitoring. */
  function localTabPanel(enableMonitoring?: boolean): {
    rootPanel: LeafPanel;
    activePanelId: string;
  } {
    const tab: TerminalTab = {
      id: "tab-1",
      sessionId: "sess-local",
      title: "zsh",
      connectionType: "local",
      contentType: "terminal",
      config: {
        type: "local",
        config: { shell: "zsh", ...(enableMonitoring === undefined ? {} : { enableMonitoring }) },
      },
      panelId: "panel-1",
      isActive: true,
    };
    return {
      rootPanel: { type: "leaf", id: "panel-1", tabs: [tab], activeTabId: "tab-1" },
      activePanelId: "panel-1",
    };
  }

  it("turning Monitor local shells off stops local monitors only (#5754)", async () => {
    await ensureMonitorsSubscribed();
    transport.seed(
      monitorsView([
        fakeMonitor("sess-local", { host: "zsh", monitorSessionId: "sess-local" }),
        fakeMonitor("mon-remote", { host: "pi", monitorSessionId: "mon-remote" }),
      ])
    );
    await flushMacrotask();
    seedLayoutState(localTabPanel());
    seedSettings({
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      monitorLocalShells: true,
    });

    await useAppStore.getState().updateSettings(
      settingsDoc({
        powerMonitoringEnabled: true,
        fileBrowserEnabled: true,
        monitorLocalShells: false,
      })
    );

    expect(mockSessionMonitoringClose).toHaveBeenCalledWith("sess-local");
    expect(mockSessionMonitoringClose).not.toHaveBeenCalledWith("mon-remote");
  });

  it("turning Monitor local shells off keeps a local connection that opted in (#5754)", async () => {
    await seedMonitor("sess-local", "zsh");
    seedLayoutState(localTabPanel(true));
    seedSettings({
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      monitorLocalShells: true,
    });

    await useAppStore.getState().updateSettings(
      settingsDoc({
        powerMonitoringEnabled: true,
        fileBrowserEnabled: true,
        monitorLocalShells: false,
      })
    );

    expect(mockSessionMonitoringClose).not.toHaveBeenCalled();
  });

  it("calls applyTheme when theme changes via updateSettings", async () => {
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "dark" });

    await useAppStore
      .getState()
      .updateSettings(
        settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "light" })
      );

    expect(mockApplyTheme).toHaveBeenCalledWith("light");
  });

  it("does not call applyTheme when theme is unchanged", async () => {
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "dark" });

    await useAppStore
      .getState()
      .updateSettings(
        settingsDoc({ powerMonitoringEnabled: false, fileBrowserEnabled: true, theme: "dark" })
      );

    expect(mockApplyTheme).not.toHaveBeenCalled();
  });

  it("calls applyTheme('system') when switching to system mode", async () => {
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "dark" });

    await useAppStore
      .getState()
      .updateSettings(
        settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "system" })
      );

    expect(mockApplyTheme).toHaveBeenCalledWith("system");
  });

  it("calls applyTheme when switching from system to light", async () => {
    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "system" });

    await useAppStore
      .getState()
      .updateSettings(
        settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "light" })
      );

    expect(mockApplyTheme).toHaveBeenCalledWith("light");
  });

  it("persists theme setting via saveSettings", async () => {
    const { saveSettings } = await import("@/services/storage");

    seedSettings({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "dark" });

    await useAppStore
      .getState()
      .updateSettings(
        settingsDoc({ powerMonitoringEnabled: true, fileBrowserEnabled: true, theme: "light" })
      );

    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
  });
});

describe("appStore — theme initialization on loadFromBackend", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("applies theme from settings on initial load", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      theme: "light",
    });

    await useAppStore.getState().loadFromBackend();

    expect(mockApplyTheme).toHaveBeenCalledWith("light");
  });

  it("applies a re-activated workspace's theme override on the FIRST apply (#3517, no flash)", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      theme: "dark",
    });
    mockGetActiveWorkspace.mockResolvedValueOnce({
      id: "ws-1",
      name: "Prod",
      settings: { theme: "light" },
    });

    try {
      await useAppStore.getState().loadFromBackend();

      // The global "dark" theme is never applied first.
      expect(mockApplyTheme).toHaveBeenCalledTimes(1);
      expect(mockApplyTheme).toHaveBeenCalledWith("light");
      expect(useAppStore.getState().activeWorkspaceName).toBe("Prod");
    } finally {
      setActiveWorkspaceLocal(null);
    }
  });

  it("applies undefined theme when settings have no theme field", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    });

    await useAppStore.getState().loadFromBackend();

    expect(mockApplyTheme).toHaveBeenCalledWith(undefined);
  });

  it("registers onThemeChange callback on initial load", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      theme: "system",
    });

    await useAppStore.getState().loadFromBackend();

    expect(mockOnThemeChange).toHaveBeenCalledTimes(1);
    expect(mockOnThemeChange).toHaveBeenCalledWith(expect.any(Function));
  });
});
