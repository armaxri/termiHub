/**
 * The buttons beside the reason of a service do what they say, in both sidebars
 * (#6063, S-005).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const { connectAgent, toastError, toastInfo, checkEmbeddedServers, keepEmbeddedServerRunning } =
  vi.hoisted(() => ({
    keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
    checkEmbeddedServers: vi.fn(() => Promise.resolve()),
    connectAgent: vi.fn(),
    toastError: vi.fn(),
    toastInfo: vi.fn((_message: string, _opts?: unknown) => "toast"),
  }));
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: connectAgent }));
vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error: toastError,
      failure: (f: ToastFailure) => failureTo(toastError, f),
      success: vi.fn(),
      info: toastInfo,
    },
  };
});
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  checkEmbeddedServers,
  keepEmbeddedServerRunning,
}));

import { ServicesSidebar } from "./ServicesSidebar";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

const EDGE = { kind: "agent", agentId: "edge" } as const;
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const TUNNEL: TunnelConfig = {
  id: "t",
  name: "Shop database",
  sshConnectionId: "conn",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
};
const PROXY: TunnelConfig = {
  ...TUNNEL,
  tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
};
const SERVER: EmbeddedServerConfig = {
  id: "s",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
  host: { kind: "thisComputer" },
};

let container: HTMLDivElement;
let root: Root;
const actions = {
  startTunnel: vi.fn(async (_id: string) => {}),
  stopTunnel: vi.fn(async (_id: string) => {}),
  saveTunnel: vi.fn(async (_tunnel: TunnelConfig) => {}),
  reconnectTunnel: vi.fn(async (_id: string) => {}),
  retryTunnelNow: vi.fn(async (_id: string) => {}),
  checkTunnelsAgain: vi.fn(async () => {}),
  keepTunnelRunning: vi.fn(async (_id: string) => {}),
  openTunnelEditorTab: vi.fn(),
  openServerEditorTab: vi.fn(),
  openConnectionEditorTab: vi.fn(),
  saveEmbeddedServer: vi.fn(async (_server: EmbeddedServerConfig) => {}),
  startEmbeddedServer: vi.fn(async (_id: string) => {}),
  stopEmbeddedServer: vi.fn(async (_id: string) => {}),
  setUnlockDialogOpen: vi.fn(),
};

/** The last of `items`. */
const last = <T,>(items: readonly T[]): T | undefined => items[items.length - 1];
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
/** Press a step: since #8114 the steps on are entries of the row's "…" menu. */
async function press(testId: string) {
  if (!q(testId)) {
    const more = q(testId.startsWith("tunnel-") ? "tunnel-more-t" : "server-more-s")!;
    act(() => {
      more.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    await act(async () => void (await Promise.resolve()));
  }
  await act(async () => q(testId)!.click());
}

async function tunnel(over: Partial<TunnelConfig>, state: Partial<TunnelState>) {
  // Inside act: a row already on screen re-renders from it.
  act(() =>
    useAppStore.setState({
      tunnels: [{ ...TUNNEL, ...over }],
      tunnelStates: { t: { tunnelId: "t", status: "error", error: "why", stats: STATS, ...state } },
    })
  );
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
}

async function server(over: Partial<EmbeddedServerConfig>, state: Partial<ServerState>) {
  act(() =>
    useAppStore.setState({
      embeddedServers: [{ ...SERVER, ...over }],
      embeddedServerStates: {
        s: { serverId: "s", status: "error", error: "why", stats: STATS, ...state },
      },
    })
  );
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState(), ...actions } as never);
  seedAgentsRegion({ remoteAgents: [{ id: "edge", name: "Edge box", config: {} } as never] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("Use another port", () => {
  it("saves the tunnel with it, then starts it", async () => {
    await tunnel({}, { cause: "portInUse" });
    await press("tunnel-use-port-t");
    const [[saved]] = actions.saveTunnel.mock.calls;
    expect(saved).toEqual({
      ...TUNNEL,
      tunnelType: { type: "local", config: { ...TUNNEL.tunnelType.config, localPort: 5433 } },
    });
    expect(actions.startTunnel).toHaveBeenCalledWith("t");
  });

  it("does so for a proxy", async () => {
    await tunnel(PROXY, { cause: "portInUse" });
    await press("tunnel-use-port-t");
    expect(actions.saveTunnel.mock.calls[0][0].tunnelType).toEqual({
      type: "dynamic",
      config: { localHost: "127.0.0.1", localPort: 1081 },
    });
  });

  it("starts nothing when a tunnel could not be saved, and says so", async () => {
    actions.saveTunnel.mockRejectedValueOnce(new Error("disk full"));
    await tunnel({}, { cause: "portInUse" });
    await press("tunnel-use-port-t");
    expect(actions.startTunnel).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      `Couldn't change the port of “Shop database” — disk full`
    );
  });

  it("saves the server with it, without moving it, then starts it", async () => {
    await server({}, { cause: "portInUse" });
    await press("server-use-port-s");
    const [[saved]] = actions.saveEmbeddedServer.mock.calls;
    expect(saved).toEqual({ ...SERVER, port: 8081, host: undefined });
    expect("host" in saved).toBe(false);
    expect(actions.startEmbeddedServer).toHaveBeenCalledWith("s");
  });

  it("starts nothing when a server could not be saved, and says so", async () => {
    actions.saveEmbeddedServer.mockRejectedValueOnce(new Error("disk full"));
    await server({}, { cause: "portInUse" });
    await press("server-use-port-s");
    expect(actions.startEmbeddedServer).not.toHaveBeenCalled();
    // The one wording for both kinds (#10147).
    expect(toastError).toHaveBeenCalledWith(`Couldn't change the port of “Docs” — disk full`);
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("uses the port this computer found free by probing (#10147)", async () => {
    await tunnel({}, { cause: "portInUse", freePort: 5440 });
    await press("tunnel-use-port-t");
    expect(actions.saveTunnel.mock.calls[0][0].tunnelType).toEqual({
      type: "local",
      config: { ...TUNNEL.tunnelType.config, localPort: 5440 },
    });
    await server({}, { cause: "portInUse", freePort: 8090 });
    await press("server-use-port-s");
    expect(actions.saveEmbeddedServer.mock.calls[0][0]).toMatchObject({ port: 8090 });
  });

  /** The Undo of the last changed-port toast. */
  function undoOfLastToast(): () => void {
    const opts = last(toastInfo.mock.calls)?.[1] as
      | { action?: { label: string; onClick: () => void } }
      | undefined;
    expect(opts?.action?.label).toBe("Undo");
    return opts!.action!.onClick;
  }

  it("tells a tunnel's changed port, and Undo stops it and puts the old one back", async () => {
    await tunnel({}, { cause: "portInUse", freePort: 5440 });
    await press("tunnel-use-port-t");
    expect(toastInfo).toHaveBeenCalledWith(
      "“Shop database” now opens on port 5440 (was 5432)",
      expect.anything()
    );
    const undo = undoOfLastToast();
    // It runs on the new port now.
    act(() =>
      useAppStore.setState({
        tunnels: [actions.saveTunnel.mock.calls[0][0]],
        tunnelStates: { t: { tunnelId: "t", status: "connected", stats: STATS } },
      })
    );
    await act(async () => undo());
    expect(actions.stopTunnel).toHaveBeenCalledWith("t");
    expect(last(actions.saveTunnel.mock.calls)?.[0]).toEqual(TUNNEL);
  });

  it("tells a server's changed port, and Undo puts the old one back", async () => {
    await server({}, { cause: "portInUse", freePort: 8090 });
    await press("server-use-port-s");
    expect(toastInfo).toHaveBeenCalledWith(
      "“Docs” now opens on port 8090 (was 8080)",
      expect.anything()
    );
    const undo = undoOfLastToast();
    act(() =>
      useAppStore.setState({
        embeddedServers: [{ ...SERVER, port: 8090 }],
        embeddedServerStates: { s: { serverId: "s", status: "running", stats: STATS } },
      })
    );
    await act(async () => undo());
    expect(actions.stopEmbeddedServer).toHaveBeenCalledWith("s");
    expect(last(actions.saveEmbeddedServer.mock.calls)?.[0]).toEqual({
      ...SERVER,
      host: undefined,
    });
  });

  it("an Undo after a start that did not take stops nothing", async () => {
    await server({}, { cause: "portInUse", freePort: 8090 });
    await press("server-use-port-s");
    const undo = undoOfLastToast();
    await act(async () => undo());
    expect(actions.stopEmbeddedServer).not.toHaveBeenCalled();
    expect(last(actions.saveEmbeddedServer.mock.calls)?.[0]).toMatchObject({ port: 8080 });
  });

  it("uses the port an agent found free there, keeping it on that agent (#9051)", async () => {
    await tunnel({ host: EDGE }, { cause: "portInUse", freePort: 5440 });
    await press("tunnel-use-port-t");
    expect(actions.saveTunnel.mock.calls[0][0]).toEqual({
      ...TUNNEL,
      host: EDGE,
      tunnelType: { type: "local", config: { ...TUNNEL.tunnelType.config, localPort: 5440 } },
    });
    expect(actions.startTunnel).toHaveBeenCalledWith("t");
    await server({ host: EDGE }, { cause: "portInUse", freePort: 2122 });
    await press("server-use-port-s");
    // Without the host, as always: the backend keeps it on that agent.
    expect(actions.saveEmbeddedServer.mock.calls[0][0]).toEqual({
      ...SERVER,
      port: 2122,
      host: undefined,
    });
    expect(actions.startEmbeddedServer).toHaveBeenCalledWith("s");
  });

  it("or the editor", async () => {
    await tunnel({}, { cause: "portInUse" });
    await press("tunnel-edit-port-t");
    expect(actions.openTunnelEditorTab).toHaveBeenCalledWith("t");
    await server({}, { cause: "portInUse" });
    await press("server-edit-port-s");
    expect(actions.openServerEditorTab).toHaveBeenCalledWith("s");
  });
});

describe("Connect agent", () => {
  it.each(["tunnel", "server"] as const)("connects the agent it runs on (%s)", async (kind) => {
    connectAgent.mockResolvedValueOnce(true);
    const away = { status: "notReachable", cause: "agentOffline" } as const;
    if (kind === "tunnel") await tunnel({ host: EDGE }, away);
    else await server({ host: EDGE }, away);
    await press(`${kind}-connect-agent-${kind[0]}`);
    expect(connectAgent.mock.calls[0][0]).toMatchObject({ id: "edge", name: "Edge box" });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says why it could not", async () => {
    connectAgent.mockRejectedValueOnce(new Error("no route"));
    await tunnel({ host: EDGE }, { status: "waiting", cause: "agentOffline" });
    await press("tunnel-connect-agent-t");
    // The failure has an id so a failed Retry replaces it in place (#9226).
    expect(toastError).toHaveBeenCalledWith("Couldn't connect to “Edge box” — no route", {
      id: "agent-connect-failure-edge",
    });
  });
});

describe("the others", () => {
  it("Check again asks the agents now", async () => {
    const silent = { status: "notReachable", cause: "agentSilent" } as const;
    await tunnel({ host: EDGE }, silent);
    await press("tunnel-check-again-t");
    expect(actions.checkTunnelsAgain).toHaveBeenCalledOnce();
    await server({ host: EDGE }, silent);
    await press("server-check-again-s");
    expect(checkEmbeddedServers).toHaveBeenCalledOnce();
  });

  it("Keep running takes back a stop the agent has not got (#6076)", async () => {
    const pending = { status: "stopping", cause: "agentOffline" } as const;
    await tunnel({ host: EDGE }, pending);
    await press("tunnel-keep-running-t");
    expect(actions.keepTunnelRunning).toHaveBeenCalledWith("t");
    await server({ host: EDGE }, pending);
    await press("server-keep-running-s");
    expect(keepEmbeddedServerRunning).toHaveBeenCalledWith("s");
    keepEmbeddedServerRunning.mockRejectedValueOnce(new Error("no"));
    await press("server-keep-running-s");
    expect(toastError).toHaveBeenCalledWith(`Couldn't keep running “Docs” — no`);
  });

  it("Let devices reach it opens the settings of a server no device reaches (#6076)", async () => {
    await server({ serverType: "tftp" }, { status: "running" });
    expect(q("server-item-s")!.getAttribute("aria-description")).toContain(
      "Only this computer, no device can reach it."
    );
    await press("server-let-reach-s");
    expect(actions.openServerEditorTab).toHaveBeenCalledWith("s");
  });

  it("Choose machine opens the editor of a service whose agent is gone", async () => {
    const gone = { kind: "agent", agentId: "gone" } as const;
    await tunnel({ host: gone }, { status: "connected" });
    await press("tunnel-choose-machine-t");
    expect(actions.openTunnelEditorTab).toHaveBeenCalledWith("t");
    await server({ host: gone }, { status: "running" });
    await press("server-choose-machine-s");
    expect(actions.openServerEditorTab).toHaveBeenCalledWith("s");
  });

  it("Unlock names the service in the unlock dialog and starts it once unlocked (#9318)", async () => {
    await tunnel({}, { status: "waiting", cause: "storeLocked" });
    await press("tunnel-unlock-t");
    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
    expect(useAppStore.getState().unlockWaiters).toEqual([
      expect.objectContaining({ service: "tunnel" }),
    ]);
    expect(actions.startTunnel).not.toHaveBeenCalled();
    await act(async () => useAppStore.getState().resolveUnlock(true));
    expect(actions.startTunnel).toHaveBeenCalledWith("t");

    await server({}, { status: "waiting", cause: "storeLocked" });
    await press("server-unlock-s");
    expect(useAppStore.getState().unlockWaiters).toEqual([
      expect.objectContaining({ service: "fileServer" }),
    ]);
    await act(async () => useAppStore.getState().resolveUnlock(true));
    expect(actions.startEmbeddedServer).toHaveBeenCalledWith("s");
  });

  it("Edit connection opens the SSH connection", async () => {
    await tunnel({}, { cause: "connection" });
    await press("tunnel-edit-connection-t");
    expect(actions.openConnectionEditorTab).toHaveBeenCalledWith("conn");
  });

  it("a tunnel on an agent that could not reach its SSH server offers Edit connection (#6217)", async () => {
    const why = "Its agent could not connect to Build Box: no route to host";
    await tunnel({ host: EDGE }, { status: "error", error: why, cause: "connection" });
    // The reason is the row's tooltip since #8114.
    const tip = q("tunnel-item-t")!.getAttribute("aria-description");
    expect(tip).toContain(why);
    expect(tip).not.toContain("Remote agent error");
    await press("tunnel-edit-connection-t");
    expect(actions.openConnectionEditorTab).toHaveBeenCalledWith("conn");
  });

  it("Choose connection opens the tunnel's editor", async () => {
    await tunnel({}, { status: "missingConnection" });
    await press("tunnel-choose-connection-t");
    expect(actions.openTunnelEditorTab).toHaveBeenCalledWith("t");
  });

  it("Retry now retries without asking: nothing flows through it", async () => {
    await tunnel({}, { status: "reconnecting" });
    await press("tunnel-retry-now-t");
    expect(actions.retryTunnelNow).toHaveBeenCalledWith("t");
    expect(actions.reconnectTunnel).not.toHaveBeenCalled();
    expect(q("confirm-tunnel-lifecycle-dialog")).toBeNull();
  });
});
