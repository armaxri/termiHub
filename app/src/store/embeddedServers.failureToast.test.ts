/**
 * A file server's start-failure toast is keyed to the server (#6248), the same
 * as a tunnel's: a new start takes it away, the server reaching Running ends
 * it, one server running never ends another's, and a failure the Services
 * sidebar already shows on the row is not toasted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";

import type { ProjectionCacheState } from "@/services/transport";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";

const { regions, startMock, toastMock } = vi.hoisted(() => ({
  toastMock: {
    error: vi.fn(),
    dismiss: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
  },
  /** One entry per live region client, newest last. */
  regions: [] as { region: string; push: (state: ProjectionCacheState) => void }[],
  startMock: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/transport", () => ({
  createTransport: () => ({ dispatch: vi.fn(), subscribe: vi.fn(), resync: vi.fn() }),
  newClientId: () => "client-test",
  newIntentId: () => "intent-test",
  ProjectionClient: class {
    private listener?: (state: ProjectionCacheState) => void;
    private entry = {
      region: "",
      push: (state: ProjectionCacheState) => this.listener?.(state),
    };
    constructor(_transport: unknown, region: string) {
      this.entry.region = region;
      regions.push(this.entry);
    }
    onChange(listener: (state: ProjectionCacheState) => void) {
      this.listener = listener;
      return () => {};
    }
    start = startMock;
    stop() {
      const at = regions.indexOf(this.entry);
      if (at >= 0) regions.splice(at, 1);
    }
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
  startEmbeddedServer: vi.fn(() => Promise.resolve()),
  stopEmbeddedServer: vi.fn(() => Promise.resolve()),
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
import { told } from "@/hooks/useServiceNextStep";

function makeServer(id: string, name: string): EmbeddedServerConfig {
  return {
    id,
    name,
    serverType: "http",
    rootDirectory: "/tmp",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: false,
    directoryListing: true,
  };
}

function state(id: string, status: ServerState["status"]): ServerState {
  return {
    serverId: id,
    status,
    stats: { activeConnections: 0, totalConnections: 0, bytesSent: 0, bytesReceived: 0 },
  };
}

const servers = [makeServer("s1", "docs"), makeServer("s2", "fw")];

function push(...states: ServerState[]): void {
  const region = regions.find((r) => r.region === "services");
  region?.push({
    version: 1,
    view: { servers, states: Object.fromEntries(states.map((s) => [s.serverId, s])) },
  });
}

/** A start of `id` that fails. */
async function failStart(id: string): Promise<void> {
  const name = servers.find((s) => s.id === id)?.name ?? "";
  await told("start", name, Promise.reject(new Error("port in use")), {
    kind: "fileServer",
    id,
  }).catch(() => {});
}

let n = 0;

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState());
  resetServiceFailures();
  vi.clearAllMocks();
  regions.length = 0;
  n = 0;
  toastMock.error.mockImplementation(() => `error-${++n}`);
  await useAppStore.getState().loadEmbeddedServers();
  push(state("s1", "stopped"), state("s2", "stopped"));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("file servers — the start-failure toast belongs to its server (#6248)", () => {
  it("ends the failure toast once the server runs", async () => {
    await failStart("s1");
    expect(toastMock.error).toHaveBeenCalledWith(`Couldn't start “docs” — port in use`);
    push(state("s1", "error"), state("s2", "stopped"));
    expect(toastMock.dismiss).not.toHaveBeenCalled();
    push(state("s1", "starting"), state("s2", "stopped"));
    push(state("s1", "running"), state("s2", "stopped"));
    expect(toastMock.dismiss).toHaveBeenCalledWith("error-1");
  });

  it("takes the failure toast away when the server is started again", async () => {
    await failStart("s1");
    await told("start", "docs", Promise.resolve(), { kind: "fileServer", id: "s1" });
    expect(toastMock.dismiss).toHaveBeenCalledWith("error-1");
  });

  it("keeps one server's failure toast when another server runs", async () => {
    await failStart("s1");
    await failStart("s2");
    push(state("s1", "error"), state("s2", "running"));
    expect(toastMock.dismiss).toHaveBeenCalledWith("error-2");
    expect(toastMock.dismiss).not.toHaveBeenCalledWith("error-1");
  });

  it("does not toast a failure the Services sidebar shows on the row", async () => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    await failStart("s1");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("toasts a failure that is not a start of a service as before", async () => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    await told("stop", "docs", Promise.reject(new Error("busy"))).catch(() => {});
    expect(toastMock.error).toHaveBeenCalledWith(`Couldn't stop “docs” — busy`);
  });
});
