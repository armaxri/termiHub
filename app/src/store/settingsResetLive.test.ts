import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { DEFAULT_LAYOUT, LAYOUT_PRESETS } from "@/types/connection";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockSaveSettings = vi.fn<(...args: any[]) => Promise<void>>(() => Promise.resolve());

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
  saveSettings: (...args: unknown[]) => mockSaveSettings(...args),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  sessionGetCapabilities: vi.fn(() => Promise.resolve({ monitoring: false, fileBrowser: false })),
  sessionMonitoringOpen: vi.fn(() => Promise.resolve()),
  sessionMonitoringClose: vi.fn(() => Promise.resolve()),
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  getDefaultShell: vi.fn(() => Promise.resolve(null)),
  connectAgent: vi.fn(),
  disconnectAgent: vi.fn(),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(),
  getCredentialStoreStatus: vi.fn(() => Promise.resolve({ mode: "none", status: "unavailable" })),
}));

import { emit, listen } from "@tauri-apps/api/event";
import { useAppStore } from "./appStore";
import { cancelDebouncedWrites } from "@/utils/debouncedWrites";
import {
  clearOverrides,
  findMatchingAction,
  getDefaultCombo,
  getEffectiveCombo,
  getOverrides,
  isActionCustomized,
  onOverridesReplaced,
  setOverrides,
} from "@/services/keybindings";
import {
  SETTINGS_RESET_EVENT,
  applySettingsResetLive,
  broadcastSettingsReset,
  listenForSettingsReset,
  resetSettingsResetListenerForTest,
} from "./settingsResetLive";

/** A custom binding nobody ships: Ctrl+Alt+J opens settings. */
const CUSTOM = [{ action: "open-settings", key: "Ctrl+Alt+J" }];

function ctrlAltJ(): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: "j", code: "KeyJ", ctrlKey: true, altKey: true });
}

describe("settings reset applied live (#7138)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.useFakeTimers();
    clearOverrides();
    resetSettingsResetListenerForTest();
  });

  afterEach(() => {
    cancelDebouncedWrites();
    clearOverrides();
    vi.useRealTimers();
  });

  it("puts a custom shortcut back to its default in the running keybinding store", () => {
    setOverrides(CUSTOM);
    expect(isActionCustomized("open-settings")).toBe(true);
    expect(findMatchingAction(ctrlAltJ())).toBe("open-settings");

    applySettingsResetLive();

    expect(getOverrides()).toEqual([]);
    expect(isActionCustomized("open-settings")).toBe(false);
    expect(getEffectiveCombo("open-settings")).toEqual(getDefaultCombo("open-settings"));
    expect(findMatchingAction(ctrlAltJ())).toBeNull();
  });

  it("tells a listing view the overrides were replaced", () => {
    const listener = vi.fn();
    const unsubscribe = onOverridesReplaced(listener);
    applySettingsResetLive();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    applySettingsResetLive();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("puts the layout and sidebar back to the startup defaults", () => {
    useAppStore.setState({
      layoutConfig: LAYOUT_PRESETS["zen"],
      sidebarView: "files",
      sidebarCollapsed: true,
    });

    applySettingsResetLive();

    const state = useAppStore.getState();
    expect(state.layoutConfig).toEqual(DEFAULT_LAYOUT);
    expect(state.sidebarView).toBe("connections");
    expect(state.sidebarCollapsed).toBe(false);
  });

  it("drops a layout write that still waits, so the old layout is not written back", async () => {
    useAppStore.getState().applyLayoutPreset("zen");

    applySettingsResetLive();
    await vi.advanceTimersByTimeAsync(1000);

    expect(mockSaveSettings).not.toHaveBeenCalled();
  });

  it("writes no old values back on the next layout or shortcut change", async () => {
    setOverrides(CUSTOM);
    useAppStore.setState({ layoutConfig: LAYOUT_PRESETS["zen"] });

    applySettingsResetLive();
    useAppStore.getState().updateLayoutConfig({ statusBarVisible: false });
    await vi.advanceTimersByTimeAsync(1000);

    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    expect(mockSaveSettings.mock.calls[0][0].layout).toEqual({
      ...DEFAULT_LAYOUT,
      statusBarVisible: false,
    });
    // What Settings ▸ Keyboard persists on its next edit: nothing custom.
    expect(getOverrides()).toEqual([]);
  });

  it("applies a reset another window announces", async () => {
    await listenForSettingsReset();
    expect(listen).toHaveBeenCalledWith(SETTINGS_RESET_EVENT, expect.any(Function));
    const handler = vi.mocked(listen).mock.calls[0][1] as () => void;

    setOverrides(CUSTOM);
    useAppStore.setState({ layoutConfig: LAYOUT_PRESETS["focus"] });
    handler();

    expect(getOverrides()).toEqual([]);
    expect(useAppStore.getState().layoutConfig).toEqual(DEFAULT_LAYOUT);
  });

  it("puts the shortcuts and layout back on an Undo another window announces (#9433)", async () => {
    await listenForSettingsReset();
    const handler = vi.mocked(listen).mock.calls[0][1] as (event: { payload: unknown }) => void;
    useAppStore.getState().applyLayoutPreset("zen");

    handler({
      payload: { undo: { keybindingOverrides: CUSTOM, layout: LAYOUT_PRESETS["focus"] } },
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(getOverrides()).toEqual(CUSTOM);
    expect(useAppStore.getState().layoutConfig).toEqual(LAYOUT_PRESETS["focus"]);
    // The Undo's own edit writes the layout; a waiting write is dropped.
    expect(mockSaveSettings).not.toHaveBeenCalled();
  });

  it("registers the window listener once", async () => {
    await listenForSettingsReset();
    await listenForSettingsReset();
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("announces the reset to every window and survives a failed emit", async () => {
    await broadcastSettingsReset();
    expect(emit).toHaveBeenCalledWith(SETTINGS_RESET_EVENT);

    vi.mocked(emit).mockRejectedValueOnce(new Error("no tauri"));
    await expect(broadcastSettingsReset()).resolves.toBeUndefined();
  });
});
