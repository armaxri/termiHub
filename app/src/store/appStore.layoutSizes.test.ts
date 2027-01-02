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

import { useAppStore } from "./appStore";
import { DEFAULT_SIDEBAR_WIDTH } from "./slices/uiChromeSlice";
import {
  applySettingsResetLive,
  applySettingsUndoLive,
  snapshotSettingsLive,
} from "./settingsResetLive";

/** The layout the last settings write carried. */
function lastSavedLayout() {
  const calls = mockSaveSettings.mock.calls;
  return calls[calls.length - 1][0].layout;
}

async function loadWithLayout(layout: Record<string, unknown> | undefined) {
  const { getSettings } = await import("@/services/storage");
  vi.mocked(getSettings).mockResolvedValueOnce({
    version: "1",
    externalConnectionFiles: [],
    powerMonitoringEnabled: true,
    fileBrowserEnabled: true,
    ...(layout ? { layout: layout as never } : {}),
  });
  await useAppStore.getState().loadFromBackend();
}

const BASE_LAYOUT = {
  activityBarPosition: "left",
  sidebarPosition: "left",
  sidebarVisible: true,
  statusBarVisible: true,
  hiddenActivityBarViews: [],
};

describe("appStore — persisted panel sizes (#10157)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at the defaults", () => {
    const s = useAppStore.getState();
    expect(s.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(s.sidebarSectionShare).toBeNull();
    expect(s.transferPanelHeight).toBeNull();
  });

  it("writes the sizes into the layout, debounced into one write", async () => {
    const s = useAppStore.getState();
    for (let w = 270; w <= 380; w += 10) s.setSidebarWidth(w);
    s.setSidebarSectionShare(62.5);
    s.setTransferPanelHeight(240);
    expect(mockSaveSettings).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);

    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    expect(lastSavedLayout()).toEqual({
      ...DEFAULT_LAYOUT,
      sidebarWidth: 380,
      sidebarSectionShare: 62.5,
      transferPanelHeight: 240,
    });
    expect(useAppStore.getState().sidebarWidth).toBe(380);
  });

  it("saves a reset to the default too, as an absent size", async () => {
    const s = useAppStore.getState();
    s.setSidebarSectionShare(70);
    s.setTransferPanelHeight(300);
    await vi.advanceTimersByTimeAsync(300);
    s.setSidebarSectionShare(null);
    s.setTransferPanelHeight(null);
    await vi.advanceTimersByTimeAsync(300);

    const layout = lastSavedLayout();
    expect(layout.sidebarSectionShare).toBeUndefined();
    expect(layout.transferPanelHeight).toBeUndefined();
  });

  it("restores the saved sizes at startup", async () => {
    await loadWithLayout({
      ...BASE_LAYOUT,
      sidebarWidth: 380,
      sidebarSectionShare: 30,
      transferPanelHeight: 240,
    });

    const s = useAppStore.getState();
    expect(s.sidebarWidth).toBe(380);
    expect(s.sidebarSectionShare).toBe(30);
    expect(s.transferPanelHeight).toBe(240);
  });

  it("a size round-trips: what one window saves, the next one starts with", async () => {
    useAppStore.getState().setSidebarWidth(344);
    useAppStore.getState().setSidebarSectionShare(40);
    await vi.advanceTimersByTimeAsync(300);
    const saved = lastSavedLayout();

    useAppStore.setState(useAppStore.getInitialState());
    await loadWithLayout(saved);

    expect(useAppStore.getState().sidebarWidth).toBe(344);
    expect(useAppStore.getState().sidebarSectionShare).toBe(40);
  });

  it("an old settings file without the sizes starts at the defaults", async () => {
    useAppStore.setState({ sidebarWidth: 500, sidebarSectionShare: 20, transferPanelHeight: 99 });
    await loadWithLayout(BASE_LAYOUT);

    const s = useAppStore.getState();
    expect(s.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(s.sidebarSectionShare).toBeNull();
    expect(s.transferPanelHeight).toBeNull();
  });

  it("a settings file without a layout starts at the defaults", async () => {
    await loadWithLayout(undefined);
    expect(useAppStore.getState().sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("ignores unusable saved sizes", async () => {
    await loadWithLayout({
      ...BASE_LAYOUT,
      sidebarWidth: -4,
      sidebarSectionShare: 400,
      transferPanelHeight: 0,
    });

    const s = useAppStore.getState();
    expect(s.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    // A share out of range is kept inside the separator's bounds.
    expect(s.sidebarSectionShare).toBe(95);
    expect(s.transferPanelHeight).toBeNull();
  });

  it("a layout preset keeps the sizes", async () => {
    useAppStore.getState().setSidebarWidth(380);
    useAppStore.getState().applyLayoutPreset("focus");
    await vi.advanceTimersByTimeAsync(300);

    expect(useAppStore.getState().sidebarWidth).toBe(380);
    expect(lastSavedLayout()).toEqual({ ...LAYOUT_PRESETS.focus, sidebarWidth: 380 });
  });

  it("Reset all settings clears the sizes, and its Undo brings them back", () => {
    const s = useAppStore.getState();
    s.setSidebarWidth(380);
    s.setSidebarSectionShare(25);
    s.setTransferPanelHeight(210);
    const snapshot = snapshotSettingsLive();

    applySettingsResetLive();
    let after = useAppStore.getState();
    expect(after.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(after.sidebarSectionShare).toBeNull();
    expect(after.transferPanelHeight).toBeNull();

    applySettingsUndoLive(snapshot);
    after = useAppStore.getState();
    expect(after.sidebarWidth).toBe(380);
    expect(after.sidebarSectionShare).toBe(25);
    expect(after.transferPanelHeight).toBe(210);
  });
});
