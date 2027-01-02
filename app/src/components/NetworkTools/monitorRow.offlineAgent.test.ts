/**
 * A new monitor its offline agent refused (#10222) reads as every other monitor
 * on an offline agent: the Offline mark and word, its agent named, Connect
 * agent as the next step and no Start that the agent would refuse again.
 */
import { describe, expect, it } from "vitest";
import type { HttpMonitorState } from "@/types/network";
import type { RemoteAgentDefinition } from "@/types/connection";
import {
  monitorMarkText,
  monitorNextSteps,
  monitorOfflineAgent,
  monitorProblems,
  monitorReasonLine,
  monitorReasonText,
  monitorRowMarker,
  monitorRunActions,
  monitorRunControl,
  monitorShownBy,
  monitorStartHeldBack,
} from "./monitorRow";

const NOW = 1_700_000_100_000;
const EDGE = { kind: "agent", agentId: "edge" } as const;

const refused: HttpMonitorState = {
  config: {
    id: "refused",
    url: "https://gateway.edge/health",
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 5_000,
    host: EDGE,
  },
  running: false,
  paused: false,
  status: "error",
  reason: "Not started: its agent is not connected.",
};

const offline: HttpMonitorState = {
  ...refused,
  config: { ...refused.config, id: "edge", url: "https://router.edge/ping" },
  status: "notReachable",
  reason: "Its agent is not connected. It may still run there; termiHub cannot tell.",
};

function agent(connectionState: "connected" | "disconnected" | "connecting") {
  return { id: "edge", name: "Edge gateway", connectionState } as RemoteAgentDefinition;
}

describe("the agent a monitor waits for (#10222)", () => {
  it("is named while it is not connected, nothing once it is or elsewhere", () => {
    expect(monitorOfflineAgent(refused, [agent("disconnected")])).toBe("Edge gateway");
    expect(monitorOfflineAgent(refused, [agent("connecting")])).toBe("Edge gateway");
    expect(monitorOfflineAgent(refused, [agent("connected")])).toBeUndefined();
    // A removed agent is not offline: its own reason says to choose a machine.
    expect(monitorOfflineAgent(refused, [])).toBeUndefined();
    const here = { ...refused, config: { ...refused.config, host: undefined } };
    expect(monitorOfflineAgent(here, [agent("disconnected")])).toBeUndefined();
  });
});

describe("a monitor its offline agent refused (#10222)", () => {
  const AGENT = "Edge gateway";

  it("has the mark and word of a monitor on an offline agent", () => {
    const seen = monitorRowMarker(refused, NOW, AGENT);
    expect(seen).toEqual(monitorRowMarker(offline, NOW));
    expect(seen).toEqual({ kind: "agentOffline", label: "Offline" });
  });

  it("names its agent in what its mark says, with no failure line under its row", () => {
    expect(monitorMarkText(refused, NOW, AGENT)).toBe(
      "Offline: Edge gateway is not connected, so it did not start."
    );
    expect(monitorReasonText(refused, NOW, AGENT)).toBeNull();
    expect(monitorReasonLine(refused, NOW, EDGE, false, AGENT)).toBeNull();
  });

  it("offers Connect agent and holds Start back until the agent is connected", () => {
    expect(monitorNextSteps(refused, EDGE, false, AGENT)).toEqual([
      { id: "connectAgent", label: "Connect agent" },
    ]);
    expect(monitorStartHeldBack(refused, AGENT)).toBe(true);
    expect(monitorRunActions(refused, EDGE, AGENT)).toEqual({
      pause: false,
      resume: false,
      stop: false,
    });
    expect(monitorRunControl(refused, EDGE, AGENT)).toBeNull();
  });

  it("is counted and filtered with the other offline ones", () => {
    const offlineOf = () => AGENT;
    expect(monitorProblems([refused, offline], NOW, offlineOf)).toEqual([
      { id: "agentOffline", label: "2 offline" },
    ]);
    expect(monitorShownBy(refused, "agentOffline", NOW, AGENT)).toBe(true);
    expect(monitorShownBy(refused, "notStarted", NOW, AGENT)).toBe(false);
  });

  it("is Not started with Start again once its agent is connected", () => {
    expect(monitorRowMarker(refused, NOW).kind).toBe("notStarted");
    expect(monitorStartHeldBack(refused, undefined)).toBe(false);
    expect(monitorRunActions(refused, EDGE).resume).toBe(true);
    expect(monitorNextSteps(refused, EDGE, true)).toEqual([]);
    expect(monitorReasonText(refused, NOW)?.text).toBe(refused.reason);
  });
});
