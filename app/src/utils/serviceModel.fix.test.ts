/**
 * The step that clears the reason of a service, drawn as its button in place of
 * Retry (#7874): Retry alone fails again until the user does it.
 */
import { describe, expect, it } from "vitest";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { ServiceCause } from "@/types/generated/ServiceCause";
import type { TunnelConfig, TunnelState, TunnelStatus } from "@/types/tunnel";
import {
  fileServerModel,
  serviceFix,
  serviceRunControl,
  tunnelModel,
  withoutAgent,
  type ServiceContext,
} from "./serviceModel";

const CONTEXT: ServiceContext = {
  agents: [{ id: "edge", name: "Edge box", config: { host: "edge.example" } as never }],
  connections: [],
};
const EDGE = { kind: "agent", agentId: "edge" } as const;
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

const TUNNEL: TunnelConfig = {
  id: "t",
  name: "Shop database",
  sshConnectionId: "shop",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 15002, remoteHost: "db", remotePort: 5432 },
  },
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
};

const tunnelState = (status: TunnelStatus, cause?: ServiceCause): TunnelState => ({
  tunnelId: "t",
  status,
  error: "why",
  cause,
  stats: STATS,
});
const tunnelWith = (status: TunnelStatus, cause?: ServiceCause, over: Partial<TunnelConfig> = {}) =>
  tunnelModel({ ...TUNNEL, ...over }, tunnelState(status, cause), CONTEXT);
const serverWith = (cause?: ServiceCause, over: Partial<EmbeddedServerConfig> = {}) => {
  const state: ServerState = { serverId: "s", status: "error", error: "why", cause, stats: STATS };
  return fileServerModel({ ...SERVER, ...over }, state, CONTEXT);
};

describe("the fix of each cause (#7874)", () => {
  it.each<[TunnelStatus, ServiceCause | undefined, string | undefined]>([
    // The port is held: the next free one clears it.
    ["error", "portInUse", "Use 15003"],
    ["error", "signInRefused", "Edit connection"],
    ["error", "connection", "Edit connection"],
    ["error", "hostKeyRevoked", "Edit connection"],
    ["error", "hostKeyUntrusted", "Review key"],
    ["error", "remotePortRefused", "Change the port"],
    ["error", "storeLocked", "Unlock"],
    // Nothing the user changes helps: Retry stays the button.
    ["error", "serverSilent", undefined],
    ["error", "other", undefined],
    ["error", undefined, undefined],
    ["notReachable", "agentSilent", undefined],
    ["reconnecting", undefined, undefined],
  ])("a tunnel that is %s because of %s: %s", (status, cause, fix) => {
    expect(serviceFix(tunnelWith(status, cause))?.label).toBe(fix);
  });

  it("not while it can be stopped or given up: that is the button then", () => {
    const waiting = tunnelWith("waiting", "storeLocked");
    expect(waiting.nextSteps.map((step) => step.id)).toEqual(["unlock"]);
    expect(serviceFix(waiting)).toBeUndefined();
    const away = tunnelWith("notReachable", "agentOffline", { host: EDGE });
    expect(away.nextSteps.map((step) => step.id)).toEqual(["connectAgent"]);
    expect(serviceFix(away)).toBeUndefined();
  });

  it("a port in use with no free one to offer: Edit is the fix", () => {
    const model = tunnelWith("error", "portInUse", { host: EDGE });
    expect(model.nextSteps.map((step) => step.id)).toEqual(["edit"]);
    expect(serviceFix(model)?.id).toBe("edit");
  });

  it("the other step stays a step, not a second fix", () => {
    const model = tunnelWith("error", "portInUse");
    expect(model.nextSteps.filter((step) => step.fix).map((step) => step.id)).toEqual(["usePort"]);
  });

  it("a deleted SSH connection: choosing another is the fix", () => {
    expect(serviceFix(tunnelWith("missingConnection"))?.id).toBe("chooseConnection");
  });

  it("an offline agent: connecting it is the fix, unless a stop waits for it", () => {
    const host = { host: EDGE };
    expect(serviceFix(tunnelWith("error", "agentOffline", host))?.id).toBe("connectAgent");
    // Keep running is that row's button already.
    expect(serviceFix(tunnelWith("stopping", "agentOffline", host))).toBeUndefined();
    // Under the agent's line it keeps that fix, as a lone row (#9279).
    expect(serviceFix(withoutAgent(tunnelWith("error", "agentOffline", host)))?.id).toBe(
      "connectAgent"
    );
  });

  it("an agent waited for too long: the fix connects it and starts the service (#9819)", () => {
    const host = { host: EDGE };
    const fix = serviceFix(tunnelWith("error", "agentOffline", host));
    expect(fix).toMatchObject({ id: "connectAgent", label: "Connect and start", thenStart: true });
    // Still within its wait, it starts by itself once the agent connects.
    const waiting = tunnelWith("waiting", "agentOffline", host).nextSteps;
    expect(waiting.find((s) => s.id === "connectAgent")).toMatchObject({
      label: "Connect agent",
    });
    expect(waiting.some((s) => s.thenStart)).toBe(false);
    // It may still run there: connecting is all that helps.
    const away = tunnelWith("notReachable", "agentOffline", host).nextSteps;
    expect(away.some((s) => s.thenStart)).toBe(false);
  });

  it("the same for a file server", () => {
    expect(serviceFix(serverWith("portInUse"))?.label).toBe("Use 8081");
    expect(serviceFix(serverWith("folderMissing"))?.id).toBe("chooseFolder");
    expect(serviceFix(serverWith("other"))).toBeUndefined();
  });
});

describe("the run control: the fix, else Retry (#8415)", () => {
  /** What the row's hover action and Space do: a step's or an action's id. */
  const control = (model: Parameters<typeof serviceRunControl>[0]) => {
    const run = serviceRunControl(model);
    return run?.step ? `step:${run.step.id}` : run?.action ? `action:${run.action.id}` : null;
  };

  it.each<[ServiceCause | undefined, string]>([
    ["signInRefused", "step:editConnection"],
    ["connection", "step:editConnection"],
    ["hostKeyUntrusted", "step:reviewKey"],
    ["hostKeyRevoked", "step:editConnection"],
    ["portInUse", "step:usePort"],
    ["remotePortRefused", "step:edit"],
    ["storeLocked", "step:unlock"],
    // Retry may well help: it stays the run control.
    ["serverSilent", "action:retry"],
    ["other", "action:retry"],
    [undefined, "action:retry"],
  ])("a failed tunnel because of %s runs %s", (cause, expected) => {
    expect(control(tunnelWith("error", cause))).toBe(expected);
  });

  it("a failed file server whose folder is gone runs Choose folder", () => {
    expect(control(serverWith("folderMissing"))).toBe("step:chooseFolder");
  });

  it("an error whose words say Retry cannot help runs Edit settings", () => {
    const state: ServerState = {
      serverId: "s",
      status: "error",
      error: "Permission denied (os error 13)",
      stats: STATS,
    };
    const model = fileServerModel(SERVER, state, CONTEXT);
    expect(model.nextSteps).toEqual([{ id: "edit", label: "Edit settings", fix: true }]);
    expect(control(model)).toBe("step:edit");
    // A timeout may pass: Retry.
    const timeout = fileServerModel(SERVER, { ...state, error: "timed out" }, CONTEXT);
    expect(control(timeout)).toBe("action:retry");
  });

  it("a deleted SSH connection runs Choose connection; a running one Stop", () => {
    expect(control(tunnelWith("missingConnection"))).toBe("step:chooseConnection");
    expect(control(tunnelWith("connected"))).toBe("action:stop");
    expect(control(tunnelWith("disconnected"))).toBe("action:start");
  });
});
