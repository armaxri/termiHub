/**
 * Services of an agent that is offline (#6778): one that the agent did not
 * answer for before it went offline reads like the others, so the agent's line
 * counts every row under it.
 */
import { describe, expect, it } from "vitest";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { ServiceCause } from "@/types/generated/ServiceCause";
import { offlineAgentOf, tunnelModel, type ServiceContext } from "./serviceModel";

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
