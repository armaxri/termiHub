/**
 * The tunnel's start-failure toast is keyed to the tunnel (#6248): after a
 * failed start and a Retry that works, no failure is left on screen; one
 * tunnel's success never ends another's failure; and a failure the Services
 * sidebar or the tunnel's Activity already shows is not toasted again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";

import type { IntentAck, ProjectionCacheState } from "@/services/transport";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

const { clientHooks, dispatchMock, toastMock } = vi.hoisted(() => ({
  clientHooks: {
    listener: null as null | ((state: ProjectionCacheState) => void),
  },
  dispatchMock: vi.fn(),
  toastMock: {
    loading: vi.fn(() => "toast-id"),
    success: vi.fn(),
    error: vi.fn(),
    failure: (f: ToastFailure) => failureTo(toastMock.error, f),
    dismiss: vi.fn(),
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

vi.mock("@/services/transport", () => ({
  createTransport: () => ({ dispatch: dispatchMock, subscribe: vi.fn(), resync: vi.fn() }),
  newClientId: () => "client-test",
  newIntentId: () => "intent-test",
  ProjectionClient: class {
    onChange(listener: (state: ProjectionCacheState) => void) {
      clientHooks.listener = listener;
      return () => {
        clientHooks.listener = null;
      };
    }
    async start() {}
    stop() {}
  },
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: toastMock };
});

import { useAppStore } from "./appStore";
import { seedLayoutState } from "@/test/layoutState";
import { createTab } from "./layoutHelpers";
import { resetServiceFailures } from "./serviceFailureToasts";
import { useEditorViews } from "@/components/ServiceEditor/editorView";

function makeTunnel(id: string, name: string): TunnelConfig {
  return {
    id,
    name,
    sshConnectionId: "conn-1",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

function makeState(id: string, status: TunnelState["status"], error?: string): TunnelState {
  return {
    tunnelId: id,
    status,
    error,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

function pushView(states: Record<string, TunnelState>, tunnels: TunnelConfig[]): void {
  clientHooks.listener?.({ version: 1, view: { tunnels, states } });
}

const accepted: IntentAck = { intentId: "intent-test", status: "accepted", produced: [] };

let n = 0;

/** Show the editor tab of tunnel `id` in the one panel. */
function showTunnelTab(id: string): void {
  const tab = createTab(
    id,
    "local",
    { type: "local", config: { shell: "zsh" } },
    "leaf-1",
    "tunnel-editor"
  );
  tab.tunnelEditorMeta = { tunnelId: id };
  seedLayoutState({
    activePanelId: "leaf-1",
    rootPanel: { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tab.id },
  });
}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState());
  useEditorViews.setState({ views: {} });
  resetServiceFailures();
  clientHooks.listener = null;
  vi.clearAllMocks();
  n = 0;
  toastMock.loading.mockImplementation(() => `loading-${++n}`);
  toastMock.error.mockImplementation((_m: string, o?: { id?: string }) => o?.id ?? `error-${++n}`);
  dispatchMock.mockResolvedValue(accepted);
  await useAppStore.getState().loadTunnels();
});

afterEach(() => {
  vi.clearAllMocks();
});

/** Start `id` and let it fail with `why`. */
async function failStart(id: string, tunnels: TunnelConfig[], why = "refused"): Promise<void> {
  await useAppStore.getState().startTunnel(id);
  const others = Object.fromEntries(
    Object.entries(useAppStore.getState().tunnelStates).filter(([k]) => k !== id)
  );
  pushView({ ...others, [id]: makeState(id, "connecting") }, tunnels);
  pushView({ ...others, [id]: makeState(id, "error", why) }, tunnels);
}

describe("tunnelSlice — the start-failure toast belongs to its tunnel (#6248)", () => {
  it("leaves no failure toast once a Retry brings the tunnel to Running", async () => {
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't start “db” — refused", {
      id: "loading-1",
    });

    // Retry: "Starting …" takes over the failure toast in place.
    await useAppStore.getState().startTunnel("t1");
    expect(toastMock.loading).toHaveBeenLastCalledWith("Starting db…", { id: "loading-1" });
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-1");
  });

  it("ends the failure toast when the tunnel runs without a Retry from here", async () => {
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    toastMock.dismiss.mockClear();
    // Started again some other way (auto-start, another window).
    pushView({ t1: makeState("t1", "connecting") }, [t1]);
    expect(toastMock.dismiss).not.toHaveBeenCalled();
    pushView({ t1: makeState("t1", "connected") }, [t1]);
    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-1");
  });

  it("ends the failure toast of a tunnel that is deleted", async () => {
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    toastMock.dismiss.mockClear();
    pushView({}, []);
    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-1");
  });

  it("keeps one tunnel's failure toast when another tunnel runs", async () => {
    const t1 = makeTunnel("t1", "db");
    const t2 = makeTunnel("t2", "web");
    const both = [t1, t2];
    pushView({ t1: makeState("t1", "disconnected"), t2: makeState("t2", "disconnected") }, both);
    await failStart("t1", both);
    const t1Toast = "loading-1";
    toastMock.dismiss.mockClear();

    await useAppStore.getState().startTunnel("t2");
    pushView({ t1: makeState("t1", "error", "refused"), t2: makeState("t2", "connecting") }, both);
    pushView({ t1: makeState("t1", "error", "refused"), t2: makeState("t2", "connected") }, both);

    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-2");
    expect(toastMock.dismiss).not.toHaveBeenCalledWith(t1Toast);
  });

  it("does not toast a failure the Services sidebar shows on the row", async () => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    expect(toastMock.error).not.toHaveBeenCalled();
    // The pending "Starting …" toast does not stay behind either.
    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-1");
  });

  it("toasts the failure while the Services sidebar is collapsed", async () => {
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: true });
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });

  it("does not toast a failure the narrow window's open drawer shows on the row (#8777)", async () => {
    // The drawer is what shows the sidebar here; `sidebarCollapsed` is the
    // wide layout's and says nothing about it.
    useAppStore.setState({
      sidebarView: "services",
      sidebarCollapsed: true,
      sidebarNarrow: true,
      sidebarDrawerOpen: true,
    });
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(toastMock.dismiss).toHaveBeenCalledWith("loading-1");
  });

  it("toasts the failure while the narrow window's drawer is closed (#8777)", async () => {
    useAppStore.setState({
      sidebarView: "services",
      sidebarCollapsed: false,
      sidebarNarrow: true,
      sidebarDrawerOpen: false,
    });
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    await failStart("t1", [t1]);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });

  it("does not toast a failure the tunnel's open Activity shows", async () => {
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    showTunnelTab("t1");
    useEditorViews.getState().show("t1", "activity");
    await failStart("t1", [t1]);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("toasts the failure while the tunnel's tab shows its Settings", async () => {
    const t1 = makeTunnel("t1", "db");
    pushView({ t1: makeState("t1", "disconnected") }, [t1]);
    showTunnelTab("t1");
    await failStart("t1", [t1]);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });

  it("does not count another tunnel's open Activity as showing this failure", async () => {
    const t1 = makeTunnel("t1", "db");
    const t2 = makeTunnel("t2", "web");
    const both = [t1, t2];
    pushView({ t1: makeState("t1", "disconnected"), t2: makeState("t2", "disconnected") }, both);
    showTunnelTab("t2");
    useEditorViews.getState().show("t2", "activity");
    await failStart("t1", both);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
  });
});
