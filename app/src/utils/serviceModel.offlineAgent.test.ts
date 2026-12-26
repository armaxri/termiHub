/**
 * Services of an agent that is offline (#6778): one that the agent did not
 * answer for before it went offline reads like the others, so the agent's line
 * counts every row under it.
 */
import { describe, expect, it } from "vitest";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { ServiceCause } from "@/types/generated/ServiceCause";
import {
  fileServerModel,
  offlineAgentOf,
  tunnelModel,
  withoutAgent,
  type ServiceContext,
} from "./serviceModel";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const OFFLINE = "Its agent is not connected. It may still run there; termiHub cannot tell.";
const SILENT = "Its agent did not answer the start. It may run there; termiHub keeps asking.";

function context(connectionState: "disconnected" | "connected"): ServiceContext {
  return {
    agents: [{ id: "edge", name: "Edge box", config: {} as never, connectionState }],
    connections: [],
  };
}

function tunnel(id: string): TunnelConfig {
  return {
    id,
    name: id,
    sshConnectionId: "ssh",
    host: { kind: "agent", agentId: "edge" },
    autoStart: false,
    reconnectOnDisconnect: false,
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
    },
  };
}

function notReachable(id: string, cause: ServiceCause, error: string): TunnelState {
  return { tunnelId: id, status: "notReachable", cause, error, stats: STATS };
}

const MIXED = [
  ["a", notReachable("a", "agentOffline", OFFLINE)],
  ["b", notReachable("b", "agentOffline", OFFLINE)],
  ["c", notReachable("c", "agentSilent", SILENT)],
] as const;

describe("a mixed agentOffline / agentSilent set (#6778)", () => {
  it("reads as one offline agent while the agent is not connected", () => {
    const models = MIXED.map(([id, state]) =>
      tunnelModel(tunnel(id), state, context("disconnected"))
    );
    for (const model of models) {
      expect(model.reason).toBe(OFFLINE);
      expect(model.nextSteps.map((s) => s.id)).toEqual(["connectAgent"]);
      expect(model.failing).toBe("listener");
    }
    // The line counts what is under it.
    expect(models.filter((m) => offlineAgentOf(m) === "edge")).toHaveLength(3);
  });

  it("keeps Check again while the agent is connected but did not answer", () => {
    const [, , [id, state]] = MIXED;
    const model = tunnelModel(tunnel(id), state, context("connected"));
    expect(model.reason).toBe(SILENT);
    expect(model.nextSteps.map((s) => s.id)).toEqual(["checkAgain"]);
    expect(offlineAgentOf(model)).toBeUndefined();
  });
});

describe("a row under its offline agent's line (#6888)", () => {
  const WAITS = "Starts when its agent connects. Waits until 14:32; after that, start it yourself.";
  const waiting: TunnelState = {
    tunnelId: "w",
    status: "waiting",
    cause: "agentOffline",
    error: WAITS,
    stats: STATS,
  };

  it("explains Stop on a not-reachable row: the stop waits for the agent", () => {
    const [[id, state]] = MIXED;
    const model = withoutAgent(tunnelModel(tunnel(id), state, context("disconnected")));
    expect(model.stateLabel).toBe("Offline");
    // Why, and its fix, as a lone row says them (#9279).
    expect(model.reason).toBe(tunnelModel(tunnel(id), state, context("disconnected")).reason);
    expect(model.reason).toBeTruthy();
    expect(model.nextSteps.map((step) => step.id)).toContain("connectAgent");
    const stop = model.actions.find((a) => a.id === "stop");
    expect(stop?.label).toBe("Stop when back");
    expect(stop?.help).toBe("Stops it when the agent connects");
  });

  it("does not add that help to Stop while it runs", () => {
    const running: TunnelState = { tunnelId: "r", status: "connected", stats: STATS };
    const model = tunnelModel(tunnel("r"), running, context("connected"));
    expect(model.actions.find((a) => a.id === "stop")?.help).toBeUndefined();
  });

  it("says only 'Waiting for agent · until 14:32'; the rest is Don't start's tooltip", () => {
    const own = tunnelModel(tunnel("w"), waiting, context("disconnected"));
    // Not under the line, the row keeps the whole sentence.
    expect(own.reason).toBe(WAITS);
    const model = withoutAgent(own);
    expect(model.stateLabel).toBe("Waiting for agent");
    expect(model.dot.label).toBe("Waiting for agent");
    expect(model.reason).toBe("until 14:32");
    const dontStart = model.actions.find((a) => a.id === "stopWaiting");
    expect(dontStart?.label).toBe("Don't start");
    expect(dontStart?.help).toBe(WAITS);
  });

  it("keeps a waiting reason it cannot shorten", () => {
    const odd = { ...waiting, error: "Starts later." };
    const model = withoutAgent(tunnelModel(tunnel("w"), odd, context("disconnected")));
    expect(model.stateLabel).toBe("Waiting");
    expect(model.reason).toBe("Starts later.");
  });
});

describe("a waiting row's deadline as data (#6892)", () => {
  // 09:05 today on this machine's clock, whatever its time zone.
  const AT = new Date(2026, 11, 8, 9, 5).getTime();
  // Another wording, or another language: nothing to read a time from.
  const WORDED = "Startet, sobald der Agent verbunden ist. Wartet bis 09:05.";
  const waiting: TunnelState = {
    tunnelId: "w",
    status: "waiting",
    cause: "agentOffline",
    error: WORDED,
    stats: STATS,
    waitsUntilMs: AT,
  };

  it("formats the time it was sent, whatever the sentence says", () => {
    const own = tunnelModel(tunnel("w"), waiting, context("disconnected"));
    expect(own.waitsUntil).toBe(AT);
    const model = withoutAgent(own);
    expect(model.stateLabel).toBe("Waiting for agent");
    expect(model.reason).toBe("until 09:05");
    // The sentence is only the tooltip of Don't start.
    expect(model.actions.find((a) => a.id === "stopWaiting")?.help).toBe(WORDED);
  });

  it("prefers the data over a time in the sentence", () => {
    const stale = { ...waiting, error: "Starts when its agent connects. Waits until 23:59." };
    const model = withoutAgent(tunnelModel(tunnel("w"), stale, context("disconnected")));
    expect(model.reason).toBe("until 09:05");
  });

  it("falls back to the sentence when an older backend sends no time", () => {
    const { waitsUntilMs: _none, ...older } = waiting;
    const english = {
      ...older,
      error: "Starts when its agent connects. Waits until 14:32; after that, start it yourself.",
    };
    const own = tunnelModel(tunnel("w"), english, context("disconnected"));
    expect(own.waitsUntil).toBeUndefined();
    expect(withoutAgent(own).reason).toBe("until 14:32");
    // Neither data nor an English sentence: the sentence stays as it is.
    const model = withoutAgent(tunnelModel(tunnel("w"), older, context("disconnected")));
    expect(model.stateLabel).toBe("Waiting");
    expect(model.reason).toBe(WORDED);
  });

  it("ignores a deadline on a row that does not wait", () => {
    const running: TunnelState = {
      tunnelId: "r",
      status: "connected",
      stats: STATS,
      waitsUntilMs: AT,
    };
    expect(tunnelModel(tunnel("r"), running, context("connected")).waitsUntil).toBeUndefined();
  });

  it("reads a file server's deadline too", () => {
    const config: EmbeddedServerConfig = {
      id: "s",
      name: "Docs",
      serverType: "http",
      rootDirectory: "/srv",
      bindHost: "127.0.0.1",
      port: 8080,
      autoStart: true,
      readOnly: true,
      host: { kind: "agent", agentId: "edge" },
    };
    const state: ServerState = {
      serverId: "s",
      status: "waiting",
      cause: "agentOffline",
      error: WORDED,
      stats: STATS,
      waitsUntilMs: AT,
    };
    const model = withoutAgent(fileServerModel(config, state, context("disconnected")));
    expect(model.reason).toBe("until 09:05");
  });
});
