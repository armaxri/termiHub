/**
 * Network tools open prefilled with a host the app knows (#6833): the tab is
 * titled after the host, a port check carries the port, an idle tab of the
 * tool is reused (#6832), and a scan result opens a new connection's editor
 * prefilled without taking over an open "New connection" draft.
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

import type { TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { useAppStore } from "./appStore";
import { layoutState } from "@/test/layoutState";

function allTabs(): TerminalTab[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs);
}

function toolTabs(tool: string): TerminalTab[] {
  return allTabs().filter((t) => t.networkDiagnosticMeta?.tool === tool);
}

function editorTabs(): TerminalTab[] {
  return allTabs().filter((t) => t.contentType === "connection-editor");
}

describe("network tools opened with a host (#6833)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("titles the tab after the host and keeps the host, port and connection", () => {
    useAppStore.getState().openNetworkDiagnosticTab("port-scanner", "db1", "conn-1", "2222");
    const [tab] = toolTabs("port-scanner");
    expect(tab.title).toBe("Port scan: db1");
    expect(tab.isActive).toBe(true);
    expect(tab.networkDiagnosticMeta).toMatchObject({
      tool: "port-scanner",
      prefillHost: "db1",
      prefillPorts: "2222",
      connectionId: "conn-1",
    });
    expect(useAppStore.getState().tabContent[tab.id].networkDiagnosticMeta?.prefillPorts).toBe(
      "2222"
    );
  });

  it("reuses an idle tab of the tool, which takes the new host", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping", "db1", "conn-1");
    s.openNetworkDiagnosticTab("ping", "db2", "conn-2");
    const tabs = toolTabs("ping");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].title).toBe("Ping: db2");
    expect(tabs[0].networkDiagnosticMeta?.prefillHost).toBe("db2");
  });

  it("opens another tab once the idle one has run", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping", "db1");
    s.markNetworkToolRun(toolTabs("ping")[0].id, "db1");
    s.openNetworkDiagnosticTab("ping", "db2");
    expect(toolTabs("ping").map((t) => t.title)).toEqual(["Ping: db1", "Ping: db2"]);
  });

  it("opens a prefilled new connection in an editor of its own", () => {
    const s = useAppStore.getState();
    s.openConnectionEditorTab("new");
    const prefill = { typeId: "ssh", settings: { host: "10.0.0.5", port: 22 } };
    s.openConnectionEditorTab("new", null, undefined, prefill);
    const tabs = editorTabs();
    expect(tabs).toHaveLength(2);
    expect(tabs[0].connectionEditorMeta?.prefill).toBeUndefined();
    expect(tabs[1].title).toBe("New SSH connection");
    expect(tabs[1].connectionEditorMeta).toMatchObject({ connectionId: "new", prefill });
    expect(tabs[1].isActive).toBe(true);
  });

  it("still focuses the open New connection editor without a prefill", () => {
    const s = useAppStore.getState();
    s.openConnectionEditorTab("new");
    s.openConnectionEditorTab("new");
    expect(editorTabs()).toHaveLength(1);
  });
});

// A tab opened on an agent runs there without changing the tool's "Run on"
// choice for its other tabs (#6878).
describe("a network tool tab's own run location (#6878)", () => {
  const lab = { kind: "agent" as const, agentId: "agent-lab" };

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("prefills the tab's run location from the agent", () => {
    useAppStore.getState().openNetworkDiagnosticTab("ping", "db1", "def-1", undefined, lab);
    const [tab] = toolTabs("ping");
    expect(tab.networkDiagnosticMeta).toMatchObject({ prefillHost: "db1", runLocation: lab });
    expect(useAppStore.getState().tabContent[tab.id].networkDiagnosticMeta?.runLocation).toEqual(
      lab
    );
  });

  it("leaves a tab opened plainly on the tool's choice", () => {
    useAppStore.getState().openNetworkDiagnosticTab("ping", "db1", "conn-1");
    expect(toolTabs("ping")[0].networkDiagnosticMeta?.runLocation).toBeUndefined();
  });

  it("a reused idle tab takes the new tab's run location, or drops its own", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("ping", "db1");
    s.openNetworkDiagnosticTab("ping", "db2", "def-2", undefined, lab);
    expect(toolTabs("ping")).toHaveLength(1);
    expect(toolTabs("ping")[0].networkDiagnosticMeta?.runLocation).toEqual(lab);
    s.openNetworkDiagnosticTab("ping", "db3");
    expect(toolTabs("ping")[0].networkDiagnosticMeta?.runLocation).toBeUndefined();
  });

  it("changes one tab's run location, leaving the tool's other tabs", () => {
    const s = useAppStore.getState();
    s.openNetworkDiagnosticTab("traceroute", "db1", "def-1", undefined, lab);
    const first = toolTabs("traceroute")[0].id;
    s.markNetworkToolRun(first, "db1");
    s.openNetworkDiagnosticTab("traceroute", "db2");
    s.setNetworkToolTabRunLocation(first, { kind: "thisComputer" });
    const content = useAppStore.getState().tabContent;
    const [a, b] = toolTabs("traceroute").map((t) => content[t.id].networkDiagnosticMeta);
    expect(a?.runLocation).toEqual({ kind: "thisComputer" });
    // A run keeps the location the tab has.
    expect(a?.hasRun).toBe(true);
    expect(b?.runLocation).toBeUndefined();
  });

  it("ignores a tab that is not a network tool", () => {
    const before = useAppStore.getState().tabContent;
    useAppStore.getState().setNetworkToolTabRunLocation("no-such-tab", lab);
    expect(useAppStore.getState().tabContent).toBe(before);
  });
});
