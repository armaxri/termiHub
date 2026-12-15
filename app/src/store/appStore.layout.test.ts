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
import { cancelDebouncedWrites, flushDebouncedWrites } from "@/utils/debouncedWrites";
import { layoutState } from "@/test/layoutState";

describe("appStore — layout state", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("initializes layoutConfig with DEFAULT_LAYOUT", () => {
    const state = useAppStore.getState();
    expect(state.layoutConfig).toEqual(DEFAULT_LAYOUT);
  });

  it("initializes layoutDialogOpen as false", () => {
    const state = useAppStore.getState();
    expect(state.layoutDialogOpen).toBe(false);
  });

  it("setLayoutDialogOpen toggles the dialog state", () => {
    useAppStore.getState().setLayoutDialogOpen(true);
    expect(useAppStore.getState().layoutDialogOpen).toBe(true);

    useAppStore.getState().setLayoutDialogOpen(false);
    expect(useAppStore.getState().layoutDialogOpen).toBe(false);
  });

  it("updateLayoutConfig merges partial update into current config", () => {
    useAppStore.getState().updateLayoutConfig({ statusBarVisible: false });

    const state = useAppStore.getState();
    expect(state.layoutConfig).toEqual({
      ...DEFAULT_LAYOUT,
      statusBarVisible: false,
    });
  });

  it("updateLayoutConfig debounce-persists settings after 300ms", async () => {
    useAppStore.getState().updateLayoutConfig({ statusBarVisible: false });

    // Not persisted yet
    expect(mockSaveSettings).not.toHaveBeenCalled();

    // Advance past debounce
    await vi.advanceTimersByTimeAsync(300);

    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    const savedSettings = mockSaveSettings.mock.calls[0][0];
    expect(savedSettings.layout).toEqual({
      ...DEFAULT_LAYOUT,
      statusBarVisible: false,
    });
  });

  it("updateLayoutConfig debounces multiple rapid calls", async () => {
    useAppStore.getState().updateLayoutConfig({ statusBarVisible: false });
    vi.advanceTimersByTime(100);
    useAppStore.getState().updateLayoutConfig({ sidebarVisible: false });
    vi.advanceTimersByTime(100);
    useAppStore.getState().updateLayoutConfig({ activityBarPosition: "right" });

    // Nothing persisted yet
    expect(mockSaveSettings).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);

    // Only one persist call with the last updateLayoutConfig's value
    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
  });

  it("applyLayoutPreset sets config from LAYOUT_PRESETS", () => {
    useAppStore.getState().applyLayoutPreset("zen");

    const state = useAppStore.getState();
    expect(state.layoutConfig).toEqual(LAYOUT_PRESETS["zen"]);
  });

  it("applyLayoutPreset debounce-persists settings after 300ms", async () => {
    useAppStore.getState().applyLayoutPreset("focus");

    expect(mockSaveSettings).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);

    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    const savedSettings = mockSaveSettings.mock.calls[0][0];
    expect(savedSettings.layout).toEqual(LAYOUT_PRESETS["focus"]);
  });

  it("applyLayoutPreset ignores unknown presets", () => {
    const before = useAppStore.getState().layoutConfig;
    useAppStore.getState().applyLayoutPreset("nonexistent" as "default");

    expect(useAppStore.getState().layoutConfig).toEqual(before);
  });

  it("loadFromBackend loads layout from settings", async () => {
    const { getSettings } = await import("@/services/storage");
    const customLayout = {
      activityBarPosition: "top" as const,
      sidebarPosition: "right" as const,
      sidebarVisible: false,
      statusBarVisible: false,
      hiddenActivityBarViews: [],
    };
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      layout: customLayout,
    });

    await useAppStore.getState().loadFromBackend();

    expect(useAppStore.getState().layoutConfig).toEqual(customLayout);
  });

  it("loadFromBackend falls back to DEFAULT_LAYOUT when settings.layout is undefined", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    });

    await useAppStore.getState().loadFromBackend();

    expect(useAppStore.getState().layoutConfig).toEqual(DEFAULT_LAYOUT);
  });

  it("loadFromBackend always starts on an open connections view, ignoring the saved view (#5010)", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      layout: {
        activityBarPosition: "left",
        sidebarPosition: "left",
        sidebarVisible: true,
        statusBarVisible: true,
        hiddenActivityBarViews: [],
        sidebarView: "services",
        sidebarCollapsed: true,
      },
    });

    await useAppStore.getState().loadFromBackend();

    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("loadFromBackend resets sidebarView to connections when saved view is files", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      layout: {
        activityBarPosition: "left",
        sidebarPosition: "left",
        sidebarVisible: true,
        statusBarVisible: true,
        hiddenActivityBarViews: [],
        sidebarView: "files",
        sidebarCollapsed: true,
      },
    });

    await useAppStore.getState().loadFromBackend();

    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("loadFromBackend defaults sidebarView to connections when not in saved layout", async () => {
    const { getSettings } = await import("@/services/storage");
    vi.mocked(getSettings).mockResolvedValueOnce({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      layout: {
        activityBarPosition: "left",
        sidebarPosition: "left",
        sidebarVisible: true,
        statusBarVisible: true,
        hiddenActivityBarViews: [],
      },
    });

    await useAppStore.getState().loadFromBackend();

    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  it("setSidebarView persists the new view and collapsed state to layoutConfig", async () => {
    useAppStore.getState().setSidebarView("files");
    await vi.runAllTimersAsync();

    expect(mockSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: expect.objectContaining({ sidebarView: "files", sidebarCollapsed: false }),
      })
    );
  });

  it("toggleSidebar persists the collapsed state to layoutConfig", async () => {
    useAppStore.getState().setSidebarView("files");
    vi.clearAllMocks();
    useAppStore.getState().toggleSidebar();
    await vi.runAllTimersAsync();

    expect(mockSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: expect.objectContaining({ sidebarView: "files", sidebarCollapsed: true }),
      })
    );
  });
});

describe("appStore — setTabSessionId", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("updates sessionId on a tab created with null sessionId", () => {
    // Regression: remote-session tabs are added with sessionId=null because the
    // terminal session is created asynchronously. setTabSessionId must update
    // the tab in the store so that the file browser's reactive effect can
    // observe the change and transition out of "Waiting for session…".
    const store = useAppStore.getState();
    store.addTab("My Session", "remote-session", {
      type: "remote-session",
      config: { agentId: "agent-1", sessionType: "local" },
    });

    const leaf = store.getAllPanels()[0];
    const tab = leaf.tabs[0];
    expect(tab.sessionId).toBeNull();

    useAppStore.getState().setTabSessionId(tab.id, "session-abc");

    const updatedLeaf = useAppStore.getState().getAllPanels()[0];
    const updatedTab = updatedLeaf.tabs.find((t) => t.id === tab.id);
    expect(updatedTab?.sessionId).toBe("session-abc");
  });

  it("clears sessionId when called with null", () => {
    const store = useAppStore.getState();
    store.addTab("My Session", "remote-session", {
      type: "remote-session",
      config: { agentId: "agent-1", sessionType: "local" },
    });

    const leaf = store.getAllPanels()[0];
    const tab = leaf.tabs[0];

    useAppStore.getState().setTabSessionId(tab.id, "session-xyz");
    useAppStore.getState().setTabSessionId(tab.id, null);

    const updatedLeaf = useAppStore.getState().getAllPanels()[0];
    const updatedTab = updatedLeaf.tabs.find((t) => t.id === tab.id);
    expect(updatedTab?.sessionId).toBeNull();
  });

  it("is a no-op for an unknown tabId", () => {
    const before = layoutState().rootPanel;
    useAppStore.getState().setTabSessionId("nonexistent-tab", "session-xyz");
    expect(layoutState().rootPanel).toBe(before);
  });
});

describe("toggleActivityBarView", () => {
  beforeEach(() => {
    useAppStore.setState({
      layoutConfig: { ...DEFAULT_LAYOUT, hiddenActivityBarViews: [] },
      sidebarView: "connections",
      sidebarCollapsed: false,
    });
  });

  it("hides a visible view", () => {
    useAppStore.getState().toggleActivityBarView("services");
    expect(useAppStore.getState().layoutConfig.hiddenActivityBarViews).toContain("services");
  });

  it("shows a hidden view", () => {
    useAppStore.setState({
      layoutConfig: { ...DEFAULT_LAYOUT, hiddenActivityBarViews: ["services"] },
    });
    useAppStore.getState().toggleActivityBarView("services");
    expect(useAppStore.getState().layoutConfig.hiddenActivityBarViews).not.toContain("services");
  });

  it("collapses the sidebar when hiding the active view", () => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    useAppStore.getState().toggleActivityBarView("services");
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);
  });

  it("is a no-op for required views (connections)", () => {
    useAppStore.getState().toggleActivityBarView("connections");
    expect(useAppStore.getState().layoutConfig.hiddenActivityBarViews).not.toContain("connections");
  });

  it("does not collapse the sidebar when hiding an inactive view", () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    useAppStore.getState().toggleActivityBarView("services");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });
});

describe("the debounced layout write (#6094)", () => {
  afterEach(() => vi.useRealTimers());

  it("is written at once when the window closes, and not again later", async () => {
    vi.useFakeTimers();
    mockSaveSettings.mockClear();
    useAppStore.getState().updateLayoutConfig({ activityBarPosition: "right" });
    await flushDebouncedWrites();
    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    expect(mockSaveSettings.mock.calls[0][0]).toMatchObject({
      layout: expect.objectContaining({ activityBarPosition: "right" }),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockSaveSettings).toHaveBeenCalledTimes(1);
  });

  it("does not throw out of its timer when the write fails at once", async () => {
    vi.useFakeTimers();
    mockSaveSettings.mockImplementationOnce(() => {
      throw new TypeError("saveSettings is not a function");
    });
    useAppStore.getState().updateLayoutConfig({ activityBarPosition: "left" });
    await expect(vi.advanceTimersByTimeAsync(1000)).resolves.not.toThrow();
  });

  it("is dropped by the teardown of a test", async () => {
    vi.useFakeTimers();
    mockSaveSettings.mockClear();
    useAppStore.getState().applyLayoutPreset("focus");
    cancelDebouncedWrites();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockSaveSettings).not.toHaveBeenCalled();
  });
});
