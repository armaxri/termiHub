/**
 * Network tool tabs name their target and are reused while idle (#6832).
 *
 * A run retitles its tab (`Ping: db1.example.com`) and marks it as holding
 * results; a quick action focuses an idle tab of the same tool (never run, no
 * typed input) and opens a new tab when none is idle.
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

import type { ConnectionConfig, TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { useAppStore } from "./appStore";
import { layoutState } from "@/test/layoutState";
import { buildKindTab, captureKindTab } from "@/utils/workspaceTabKinds";

const LOCAL_CONFIG: ConnectionConfig = { type: "local", config: { shell: "zsh" } };

function allTabs(): TerminalTab[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs);
}

function toolTabs(tool: string): TerminalTab[] {
  return allTabs().filter((t) => t.networkDiagnosticMeta?.tool === tool);
}

function activeTab(): TerminalTab | undefined {
  return allTabs().find((t) => t.isActive);
}

describe("network tool tabs (#6832)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("a run retitles the tab after its target and keeps the map in sync", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping");
    const tab = toolTabs("ping")[0];
    expect(tab.title).toBe("Ping");

    s.markNetworkToolRun(tab.id, " db1.example.com ");
    const after = toolTabs("ping")[0];
    expect(after.title).toBe("Ping: db1.example.com");
    expect(after.networkDiagnosticMeta?.hasRun).toBe(true);
    expect(useAppStore.getState().tabContent[tab.id].title).toBe("Ping: db1.example.com");
  });

  it("a run's host survives a restart, so the restored tab shows it (#8113)", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping");
    const id = toolTabs("ping")[0].id;
    useAppStore.getState().markNetworkToolRun(id, " db1.example.com ");

    const saved = captureKindTab(toolTabs("ping")[0], []);
    expect(saved?.networkTool?.prefillHost).toBe("db1.example.com");
    const restored = buildKindTab(saved!, []);
    expect("tab" in restored && restored.tab.networkDiagnosticMeta?.prefillHost).toBe(
      "db1.example.com"
    );
  });

  it("titles each tool after its run, with the DNS record type", () => {
    const s = useAppStore.getState();
    const cases: [Parameters<typeof s.openNetworkDiagnosticTab>[0], string, string?][] = [
      ["port-scanner", "192.168.1.0/24"],
      ["ping-sweep", "10.0.0.0/24"],
      ["traceroute", "gateway"],
      ["dns-lookup", "example.com", "MX"],
    ];
    for (const [tool, target, detail] of cases) {
      s.openNetworkDiagnosticTab(tool);
      useAppStore.getState().markNetworkToolRun(toolTabs(tool)[0].id, target, detail);
    }
    expect(toolTabs("port-scanner")[0].title).toBe("Port check: 192.168.1.0/24");
    expect(toolTabs("ping-sweep")[0].title).toBe("Ping sweep: 10.0.0.0/24");
    expect(toolTabs("traceroute")[0].title).toBe("Traceroute: gateway");
    expect(toolTabs("dns-lookup")[0].title).toBe("DNS: example.com (MX)");
  });

  it("a blank target leaves the tab's title alone", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping");
    const id = toolTabs("ping")[0].id;
    s.markNetworkToolRun(id, "  ");
    expect(toolTabs("ping")[0].title).toBe("Ping");
    expect(toolTabs("ping")[0].networkDiagnosticMeta?.hasRun).toBeFalsy();
  });

  it("a quick action focuses an idle tab of the same tool instead of opening another", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping");
    const pingId = toolTabs("ping")[0].id;
    s.addTab("Shell", "local", LOCAL_CONFIG);
    expect(activeTab()?.id).not.toBe(pingId);

    useAppStore.getState().openNetworkDiagnosticTab("ping");
    expect(toolTabs("ping")).toHaveLength(1);
    expect(activeTab()?.id).toBe(pingId);
  });

  it("never reuses a tab that has run: three hosts give three named tabs", () => {
    for (const host of ["db1", "db2", "gateway"]) {
      useAppStore.getState().openNetworkDiagnosticTab("ping");
      const fresh = toolTabs("ping").find((t) => !t.networkDiagnosticMeta?.hasRun)!;
      useAppStore.getState().markNetworkToolRun(fresh.id, host);
    }
    expect(toolTabs("ping").map((t) => t.title)).toEqual([
      "Ping: db1",
      "Ping: db2",
      "Ping: gateway",
    ]);
  });

  it("never reuses a tab with typed input; one marked not edited is idle again", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("traceroute");
    const id = toolTabs("traceroute")[0].id;
    s.setNetworkToolEdited(id, true);

    useAppStore.getState().openNetworkDiagnosticTab("traceroute");
    expect(toolTabs("traceroute")).toHaveLength(2);

    useAppStore.getState().setNetworkToolEdited(id, false);
    useAppStore.getState().openNetworkDiagnosticTab("traceroute");
    expect(toolTabs("traceroute")).toHaveLength(2);
    expect(activeTab()?.id).toBe(id);
  });

  it("does not reuse another tool's idle tab", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping");
    useAppStore.getState().openNetworkDiagnosticTab("traceroute");
    expect(toolTabs("ping")).toHaveLength(1);
    expect(toolTabs("traceroute")).toHaveLength(1);
  });

  it("a reused idle tab takes the new prefill host and title", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("dns-lookup");
    const id = toolTabs("dns-lookup")[0].id;
    useAppStore.getState().openNetworkDiagnosticTab("dns-lookup", "db1.example.com");
    const tab = toolTabs("dns-lookup")[0];
    expect(toolTabs("dns-lookup")).toHaveLength(1);
    expect(tab.id).toBe(id);
    expect(tab.title).toBe("DNS: db1.example.com");
    expect(tab.networkDiagnosticMeta?.prefillHost).toBe("db1.example.com");
    expect(useAppStore.getState().tabContent[id].networkDiagnosticMeta?.prefillHost).toBe(
      "db1.example.com"
    );
  });

  it("tools without a target keep opening a tab each time", () => {
    useAppStore.getState().openNetworkDiagnosticTab("open-ports");
    useAppStore.getState().openNetworkDiagnosticTab("open-ports");
    expect(toolTabs("open-ports")).toHaveLength(2);
  });
});
