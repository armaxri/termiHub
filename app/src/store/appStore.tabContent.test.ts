/**
 * appStore `tabContent` by-id content map (part of #2283 — the layout data-flow
 * inversion).
 *
 * Pins the seam that keeps rich tab **content** authoritative in `appStore`,
 * keyed by tab id, as the layout projection region takes over panel-tree
 * **structure**. Two guarantees:
 *
 *  1. **Maintenance parity** — after open / rename / session-update /
 *     scrollback-replay-clear / close, the map entry reconstructs a tab that is
 *     content-identical to the authoritative in-tree {@link TerminalTab}, and a
 *     closed tab is pruned.
 *  2. **Render parity** — composing the render tree from the projection yields
 *     byte-identical output whether content is sourced from the map or from the
 *     in-tree tab, so switching render composition onto the map cannot change
 *     what the user sees.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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

import type { ConnectionConfig, PanelNode, TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { useAppStore } from "./appStore";
import { extractTabContent } from "./layoutHelpers";
import { layoutState } from "@/test/layoutState";

const LOCAL_CONFIG: ConnectionConfig = { type: "local", config: { shell: "zsh" } };

/** Every tab currently in the active panel tree, flattened. */
function allTabs(): TerminalTab[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs);
}

describe("appStore — tabContent by-id map (#2283)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("starts empty (the initial panel has no tabs)", () => {
    expect(useAppStore.getState().tabContent).toEqual({});
  });

  it("addTab populates the map with the new tab's non-structural content", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    const tab = allTabs().find((t) => t.id === id)!;
    // The map entry equals the in-tree tab projected to content (no panelId/isActive).
    expect(useAppStore.getState().tabContent[id]).toEqual(extractTabContent(tab));
    expect(useAppStore.getState().tabContent[id]).not.toHaveProperty("panelId");
    expect(useAppStore.getState().tabContent[id]).not.toHaveProperty("isActive");
  });

  it("renameTab mirrors the new title into the map, in sync with the tree", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    useAppStore.getState().renameTab(id, "Renamed");
    expect(useAppStore.getState().tabContent[id].title).toBe("Renamed");
    const tab = allTabs().find((t) => t.id === id)!;
    expect(useAppStore.getState().tabContent[id]).toEqual(extractTabContent(tab));
  });

  it("renameTabByUser keeps the automatic title; an empty name restores it (#7929)", () => {
    const id = layoutState().addTab("web-01", "local", LOCAL_CONFIG);
    const content = () => useAppStore.getState().tabContent[id];
    useAppStore.getState().renameTabByUser(id, "  build box  ");
    expect(content().title).toBe("build box");
    expect(content().autoTitle).toBe("web-01");
    // A second rename keeps the first automatic title.
    useAppStore.getState().renameTabByUser(id, "deploy");
    expect(content().autoTitle).toBe("web-01");
    // Clearing the name brings the automatic title back.
    useAppStore.getState().renameTabByUser(id, "   ");
    expect(content().title).toBe("web-01");
    expect(content().autoTitle).toBeUndefined();
    const tab = allTabs().find((t) => t.id === id)!;
    expect(content()).toEqual(extractTabContent(tab));
  });

  it("renameTab from code makes the new title the automatic one (#7929)", () => {
    const id = layoutState().addTab("web-01", "local", LOCAL_CONFIG);
    useAppStore.getState().renameTabByUser(id, "mine");
    useAppStore.getState().renameTab(id, "notes.txt");
    expect(useAppStore.getState().tabContent[id].title).toBe("notes.txt");
    expect(useAppStore.getState().tabContent[id].autoTitle).toBeUndefined();
  });

  it("setTabSessionId mirrors the session id into the map, in sync with the tree", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    useAppStore.getState().setTabSessionId(id, "sess-42");
    expect(useAppStore.getState().tabContent[id].sessionId).toBe("sess-42");
    const tab = allTabs().find((t) => t.id === id)!;
    expect(useAppStore.getState().tabContent[id]).toEqual(extractTabContent(tab));
  });

  it("clearPendingScrollbackReplay mirrors the cleared flag into the map", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    // Seed the flag in the map (the sole content authority since #2562/#2566), then
    // clear it — the region-derived tree recomposes the flag from the map.
    useAppStore.setState((s) => ({
      tabContent: {
        ...s.tabContent,
        [id]: { ...s.tabContent[id], pendingScrollbackReplay: true },
      },
    }));
    useAppStore.getState().clearPendingScrollbackReplay(id);
    expect(useAppStore.getState().tabContent[id].pendingScrollbackReplay).toBe(false);
    const tab = allTabs().find((t) => t.id === id)!;
    expect(useAppStore.getState().tabContent[id]).toEqual(extractTabContent(tab));
  });

  it("closeTab prunes the tab's entry from the map", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    const panelId = allTabs().find((t) => t.id === id)!.panelId;
    expect(useAppStore.getState().tabContent[id]).toBeDefined();
    useAppStore.getState().closeTab(id, panelId);
    expect(useAppStore.getState().tabContent[id]).toBeUndefined();
  });

  it("content map mirrors a mix of terminal and editor tabs", () => {
    // A mix of a terminal tab and an editor tab — both mapped since slice C.
    useAppStore.getState().addTab("Shell", "local", LOCAL_CONFIG);
    useAppStore.getState().openScratchEditorTab("Notes", "notes.md", "hello");
    useAppStore.getState().addTab("Shell 2", "local", LOCAL_CONFIG);

    // Every tab in the tree has a content-identical map entry.
    for (const t of allTabs()) {
      expect(useAppStore.getState().tabContent[t.id]).toEqual(extractTabContent(t));
    }
  });

  it("content map stays in sync after rename + session update", () => {
    const id = layoutState().addTab("Shell", "local", LOCAL_CONFIG);
    useAppStore.getState().renameTab(id, "Renamed");
    useAppStore.getState().setTabSessionId(id, "sess-7");

    const tab = allTabs().find((t) => t.id === id)!;
    expect(useAppStore.getState().tabContent[id]).toEqual(extractTabContent(tab));
    expect(useAppStore.getState().tabContent[id].title).toBe("Renamed");
    expect(useAppStore.getState().tabContent[id].sessionId).toBe("sess-7");
  });
});

describe("appStore — comprehensive tabContent map for every tab type (#2283 slice C)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  /** Open a tab of each instrumented content type into the active panel. */
  function openOneOfEach(): void {
    const s = layoutState();
    s.addTab("Shell", "local", LOCAL_CONFIG);
    s.openSettingsTab();
    s.openLogViewerTab();
    s.openNetworkDiagnosticTab("ping");
    s.openTransferViewTab({ remoteTabId: null });
    s.openScratchEditorTab("Notes", "notes.md", "hi");
    s.openConnectionEditorTab("new");
    s.openTunnelEditorTab(null);
    s.openWorkspaceEditorTab(null);
    s.selectPlugin("p1");
  }

  it("every rendered tab resolves its content from the map (no fallback needed)", () => {
    openOneOfEach();
    const { rootPanel, tabContent } = layoutState();

    for (const leaf of getAllLeaves(rootPanel)) {
      for (const t of leaf.tabs) {
        // The map holds a content-identical entry for EVERY tab in the tree.
        expect(tabContent[t.id]).toBeDefined();
        expect(tabContent[t.id]).toEqual(extractTabContent(t));
      }
    }
  });

  it.each([
    ["settings", () => useAppStore.getState().openSettingsTab()],
    ["log-viewer", () => useAppStore.getState().openLogViewerTab()],
    ["network-diagnostic", () => useAppStore.getState().openNetworkDiagnosticTab("ping")],
    ["transfer-view", () => useAppStore.getState().openTransferViewTab({ remoteTabId: null })],
    ["editor", () => useAppStore.getState().openScratchEditorTab("N", "n.md", "x")],
    ["connection-editor", () => useAppStore.getState().openConnectionEditorTab("new")],
    ["tunnel-editor", () => useAppStore.getState().openTunnelEditorTab(null)],
    ["server-editor", () => useAppStore.getState().openServerEditorTab(null)],
    ["workspace-editor", () => useAppStore.getState().openWorkspaceEditorTab(null)],
    ["plugin-detail", () => useAppStore.getState().selectPlugin("p1")],
  ])("%s: open tracks content, close prunes it", (type, open) => {
    open();
    const tab = allTabs().find((t) => t.contentType === type)!;
    expect(tab).toBeDefined();
    expect(useAppStore.getState().tabContent[tab.id]).toEqual(extractTabContent(tab));

    useAppStore.getState().closeTab(tab.id, tab.panelId);
    expect(useAppStore.getState().tabContent[tab.id]).toBeUndefined();
  });

  it("openTransferViewTab titles the tab after its remote and focuses an existing one", () => {
    const s = useAppStore.getState();
    const sshId = s.addTab("prod", "ssh", { type: "ssh", config: { host: "prod" } });
    s.openTransferViewTab({ remoteTabId: sshId, remotePath: "/srv" });
    const views = () => allTabs().filter((t) => t.contentType === "transfer-view");
    expect(views()).toHaveLength(1);
    expect(views()[0].title).toBe("Transfer: prod");
    expect(views()[0].transferViewMeta).toEqual({ remoteTabId: sshId, remotePath: "/srv" });

    useAppStore.getState().setActiveTab(sshId, views()[0].panelId);
    useAppStore.getState().openTransferViewTab({ remoteTabId: sshId });
    expect(views()).toHaveLength(1);
    expect(views()[0].isActive).toBe(true);
  });

  // #6830: the HTTP monitor page is one tab; opening it again focuses it.
  it("openNetworkDiagnosticTab keeps one HTTP monitor tab and focuses it", () => {
    const monitors = () =>
      allTabs().filter((t) => t.networkDiagnosticMeta?.tool === "http-monitor");
    useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
    const shellId = useAppStore.getState().addTab("Shell", "local", LOCAL_CONFIG);
    expect(monitors()[0].isActive).toBe(false);

    useAppStore.getState().openNetworkDiagnosticTab("http-monitor");
    expect(monitors()).toHaveLength(1);
    expect(monitors()[0].isActive).toBe(true);
    expect(allTabs().find((t) => t.id === shellId)?.isActive).toBe(false);

    // Other tools open a tab per run: an idle one is reused until it runs (#6832).
    useAppStore.getState().openNetworkDiagnosticTab("ping");
    const ping = allTabs().find((t) => t.networkDiagnosticMeta?.tool === "ping")!;
    useAppStore.getState().markNetworkToolRun(ping.id, "db1");
    useAppStore.getState().openNetworkDiagnosticTab("ping");
    expect(allTabs().filter((t) => t.networkDiagnosticMeta?.tool === "ping")).toHaveLength(2);
  });

  // #5183: a failed connect's Edit connection action carries a focus request
  // into a new editor tab, and into an already-open one (with a fresh nonce).
  it("openConnectionEditorTab carries a focus request into new and open editors", () => {
    const editors = () => allTabs().filter((t) => t.contentType === "connection-editor");
    useAppStore.getState().openConnectionEditorTab("conn-1", undefined, {
      field: "port",
      nonce: 1,
    });
    expect(editors()).toHaveLength(1);
    expect(editors()[0].connectionEditorMeta?.focusRequest).toEqual({ field: "port", nonce: 1 });
    expect(useAppStore.getState().tabContent[editors()[0].id]).toEqual(
      extractTabContent(editors()[0])
    );

    useAppStore.getState().openConnectionEditorTab("conn-1", undefined, {
      field: "host",
      nonce: 2,
    });
    expect(editors()).toHaveLength(1);
    expect(editors()[0].isActive).toBe(true);
    expect(editors()[0].connectionEditorMeta?.focusRequest).toEqual({ field: "host", nonce: 2 });
    expect(useAppStore.getState().tabContent[editors()[0].id]).toEqual(
      extractTabContent(editors()[0])
    );

    // Without a request an open editor keeps its meta untouched.
    useAppStore.getState().openConnectionEditorTab("conn-1");
    expect(editors()[0].connectionEditorMeta?.focusRequest).toEqual({ field: "host", nonce: 2 });
  });

  it("selectPlugin reuse re-points meta and keeps the map in sync", () => {
    useAppStore.getState().selectPlugin("p1");
    const first = allTabs().find((t) => t.contentType === "plugin-detail")!;
    expect(useAppStore.getState().tabContent[first.id]).toEqual(extractTabContent(first));

    // Selecting another plugin REUSES the single plugin-detail tab (re-points its
    // meta) rather than opening a second — the map entry must follow.
    useAppStore.getState().selectPlugin("p2");
    const reused = allTabs().find((t) => t.contentType === "plugin-detail")!;
    expect(reused.id).toBe(first.id);
    expect((reused as { pluginDetailMeta?: { pluginId: string } }).pluginDetailMeta?.pluginId).toBe(
      "p2"
    );
    expect(useAppStore.getState().tabContent[reused.id]).toEqual(extractTabContent(reused));
  });

  it("openScratchEditorTab tracks editorMeta in the content map", () => {
    useAppStore.getState().openScratchEditorTab("Notes", "notes.md", "content");
    const tab = allTabs().find((t) => t.contentType === "editor")!;
    // The editorMeta rides in the map entry (content, not structure).
    expect(useAppStore.getState().tabContent[tab.id]).toEqual(extractTabContent(tab));
    expect(
      (useAppStore.getState().tabContent[tab.id] as { editorMeta?: { scratch?: boolean } })
        .editorMeta?.scratch
    ).toBe(true);
  });
});

describe("appStore — region→appStore layout mirror (#2283 slice E1)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("does not strand a tab opened without a layout intent (open mid-flight)", () => {
    const s = layoutState();
    // A real structural op syncs the region to appStore.
    s.addTab("Shell", "local", LOCAL_CONFIG);
    // A non-intent structural writer: the settings tab is added to appStore but
    // not dispatched to the region (E1 keeps such openers local; E2 reseeds them).
    s.openSettingsTab();
    const settingsId = allTabs().find((t) => t.contentType === "settings")?.id;
    expect(settingsId).toBeTruthy();

    // A subsequent mirror-firing op must NOT drop the locally-added settings tab:
    // its `pre`/`post` snapshots are built from the current appStore (which holds
    // the tab), so the composed view carries it through.
    s.splitPanel("horizontal");

    const idsAfter = allTabs().map((t) => t.id);
    expect(idsAfter).toContain(settingsId);
    expect(getAllLeaves(layoutState().rootPanel).length).toBe(2);
  });

  it("a locally-opened tab stays in the composed tree after a non-intent write", () => {
    const s = layoutState();
    s.addTab("Shell", "local", LOCAL_CONFIG);
    s.openSettingsTab();

    // Opening the settings tab is a non-intent structural write: it reseeds the
    // region, so the composed tree keeps the tab rather than losing it to a view
    // that predates the write.
    const withSettings = allTabs().map((t) => t.id);
    expect(withSettings.some((id) => id !== undefined)).toBe(true);
    // The settings tab is present in the live composed tree.
    expect(allTabs().some((t) => t.contentType === "settings")).toBe(true);
  });

  it("preserves directional lastActiveLeafId marks across mirror recompositions (#448)", () => {
    const s = layoutState();
    s.addTab("Shell", "local", LOCAL_CONFIG);
    s.splitPanel("horizontal");
    const root0 = layoutState().rootPanel as PanelNode & { id: string };
    expect(root0.type).toBe("split");
    const leaves = getAllLeaves(layoutState().rootPanel).map((l) => l.id);
    expect(leaves).toHaveLength(2);
    const [p1] = leaves;

    // Focus a panel — the #448 subscription marks the root split's last-focused
    // child. The mark lives only in appStore (the backend does not mark), so the
    // mirror must re-apply it on every recompose.
    s.setActivePanel(p1);
    const markedRoot = layoutState().rootPanel as PanelNode & {
      lastActiveLeafId?: string;
    };
    expect(markedRoot.lastActiveLeafId).toBe(p1);

    // A subsequent mirror-firing op (a resize — no focus change) must not drop it.
    s.setPanelSizes(root0.id, [70, 30]);
    const afterRoot = layoutState().rootPanel as PanelNode & {
      lastActiveLeafId?: string;
      sizes?: number[];
    };
    expect(afterRoot.lastActiveLeafId).toBe(p1);
    expect(afterRoot.sizes).toEqual([70, 30]);
  });
});
