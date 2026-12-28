/**
 * Starting, stopping or restarting a service gives the same feedback for
 * tunnels and file servers (#9820): no loading toast while it runs (its row
 * says Starting/Stopping), nothing while its row or Activity is on screen (its
 * state mark is the feedback), and one outcome toast when neither is, such as
 * a start from the palette with Services closed. Failures keep their toast.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";

import type { IntentAck, ProjectionCacheState } from "@/services/transport";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";

const { regions, dispatchMock, toastMock, serverApi } = vi.hoisted(() => ({
  regions: {} as Record<string, (state: ProjectionCacheState) => void>,
  dispatchMock: vi.fn(),
  toastMock: {
    loading: vi.fn(() => "loading-id"),
    success: vi.fn(() => "success-id"),
    info: vi.fn(),
    error: vi.fn(() => "error-id"),
    dismiss: vi.fn(),
  },
  serverApi: {
    start: vi.fn(() => Promise.resolve()),
    stop: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("@/services/transport", () => ({
  createTransport: () => ({ dispatch: dispatchMock, subscribe: vi.fn(), resync: vi.fn() }),
  newClientId: () => "client-test",
  newIntentId: () => "intent-test",
  ProjectionClient: class {
    constructor(
      _transport: unknown,
      private region: string
    ) {}
    onChange(listener: (state: ProjectionCacheState) => void) {
      regions[this.region] = listener;
      return () => {};
    }
    async start() {}
    stop() {}
  },
}));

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
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/embeddedServerApi", () => ({
  saveEmbeddedServer: vi.fn(() => Promise.resolve()),
  deleteEmbeddedServer: vi.fn(() => Promise.resolve()),
  restoreEmbeddedServer: vi.fn(() => Promise.resolve()),
  startEmbeddedServer: serverApi.start,
  stopEmbeddedServer: serverApi.stop,
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { ...toastMock, failure: (f: ToastFailure) => failureTo(toastMock.error, f) },
  };
});

import { useAppStore } from "./appStore";
import { resetServiceFailures } from "./serviceFailureToasts";
import { seedLayoutState } from "@/test/layoutState";
import { createTab } from "./layoutHelpers";
import { useEditorViews } from "@/components/ServiceEditor/editorView";

const tunnel: TunnelConfig = {
  id: "t1",
  name: "db",
  sshConnectionId: "conn-1",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
};

const server: EmbeddedServerConfig = {
  id: "s1",
  name: "docs",
  serverType: "http",
  rootDirectory: "/tmp",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: false,
  directoryListing: true,
};

function tunnelAt(status: TunnelState["status"], error?: string): void {
  const state: TunnelState = {
    tunnelId: "t1",
    status,
    error,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
  regions.tunnels?.({ version: 1, view: { tunnels: [tunnel], states: { t1: state } } });
}

function serverAt(status: ServerState["status"]): void {
  const state: ServerState = {
    serverId: "s1",
    status,
    stats: { activeConnections: 0, totalConnections: 0, bytesSent: 0, bytesReceived: 0 },
  };
  regions.services?.({ version: 1, view: { servers: [server], states: { s1: state } } });
}

const accepted: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };

/** One kind of service: how to start, stop and restart it, and let it settle. */
interface Kind {
  name: string;
  label: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  /** The backend's answer to a start/restart: it now runs. */
  runs: () => void;
}

const kinds: Kind[] = [
  {
    name: "tunnel",
    label: "“db”",
    start: () => useAppStore.getState().startTunnel("t1"),
    stop: () => useAppStore.getState().stopTunnel("t1"),
    restart: () => useAppStore.getState().reconnectTunnel("t1"),
    runs: () => {
      tunnelAt("connecting");
      tunnelAt("connected");
    },
  },
  {
    name: "file server",
    label: "“docs”",
    start: () => useAppStore.getState().startEmbeddedServer("s1"),
    stop: () => useAppStore.getState().stopEmbeddedServer("s1"),
    restart: () => useAppStore.getState().restartEmbeddedServer("s1"),
    runs: () => serverAt("running"),
  },
];

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState());
  resetServiceFailures();
  useEditorViews.setState({ views: {} });
  vi.clearAllMocks();
  dispatchMock.mockResolvedValue(accepted);
  await useAppStore.getState().loadTunnels();
  await useAppStore.getState().loadEmbeddedServers();
  tunnelAt("disconnected");
  serverAt("stopped");
});

function showServicesSidebar(): void {
  useAppStore.setState({
    sidebarView: "services",
    sidebarCollapsed: false,
    layoutConfig: { ...useAppStore.getState().layoutConfig, sidebarVisible: true },
  });
}

describe.each(kinds)("$name run feedback (#9820)", (kind) => {
  it("shows no loading toast for a start, stop or restart", async () => {
    await kind.start();
    kind.runs();
    await kind.restart();
    kind.runs();
    await kind.stop();
    expect(toastMock.loading).not.toHaveBeenCalled();
  });

  it("changes only the row when started and stopped from it", async () => {
    showServicesSidebar();
    await kind.start();
    kind.runs();
    await kind.restart();
    kind.runs();
    await kind.stop();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("tells the outcome of a start once it runs, when its row is not on screen", async () => {
    await kind.start();
    kind.runs();
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith(`Started ${kind.label}`, expect.anything());
  });

  it("tells the outcome of a stop and a restart when its row is not on screen", async () => {
    await kind.stop();
    expect(toastMock.success).toHaveBeenLastCalledWith(`Stopped ${kind.label}`, expect.anything());
    await kind.restart();
    kind.runs();
    expect(toastMock.success).toHaveBeenLastCalledWith(
      `Restarted ${kind.label}`,
      expect.anything()
    );
  });
});

describe("one outcome toast per service (#9820)", () => {
  it("does not tell a tunnel's start before it runs", async () => {
    await useAppStore.getState().startTunnel("t1");
    tunnelAt("connecting");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("still tells a tunnel's failure when its row is not on screen", async () => {
    await useAppStore.getState().startTunnel("t1");
    tunnelAt("connecting");
    tunnelAt("error", "connection refused");
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — connection refused");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("does not tell a later mid-session reconnect", async () => {
    await useAppStore.getState().startTunnel("t1");
    tunnelAt("connected");
    tunnelAt("disconnected");
    tunnelAt("connected");
    expect(toastMock.success).toHaveBeenCalledTimes(1);
  });
});

describe("a tunnel that starts with its connection (#9820)", () => {
  it("tells its outcome when its row is not on screen", async () => {
    tunnelAt("disconnected");
    useAppStore.setState({
      tunnels: [{ ...tunnel, startWithConnection: true }],
    });
    await useAppStore.getState().startConnectionTunnels("conn-1");
    expect(dispatchMock).toHaveBeenCalled();
    tunnelAt("connecting");
    tunnelAt("connected");
    expect(toastMock.success).toHaveBeenCalledWith("Started “db”", expect.anything());
  });
});

describe("a service whose editor tab is on screen (#9820)", () => {
  it("tells no outcome: its run control shows it, on Settings too", async () => {
    const tab = createTab(
      "t1",
      "local",
      { type: "local", config: { shell: "zsh" } },
      "leaf-1",
      "tunnel-editor"
    );
    tab.tunnelEditorMeta = { tunnelId: "t1" };
    seedLayoutState({
      activePanelId: "leaf-1",
      rootPanel: { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tab.id },
    });
    await useAppStore.getState().startTunnel("t1");
    tunnelAt("connecting");
    tunnelAt("connected");
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
