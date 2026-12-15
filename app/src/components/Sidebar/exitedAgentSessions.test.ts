import { describe, it, expect } from "vitest";
import type { AgentSessionInfo } from "@/services/api";
import { exitedAgentSessions } from "./exitedAgentSessions";

function session(sessionId: string, extra: Partial<AgentSessionInfo> = {}): AgentSessionInfo {
  return {
    sessionId,
    title: sessionId,
    type: "shell",
    status: "running",
    attached: false,
    ...extra,
  };
}

describe("exitedAgentSessions (#7495)", () => {
  it("finds a persistent session by its definition and keeps its exited tab", () => {
    const result = exitedAgentSessions(
      "agent",
      [session("s1", { definitionId: "d1" }), session("s2", { definitionId: "d2" })],
      new Map([["agent:d1", "tab-1"]])
    );
    expect([...result.ids]).toEqual(["s1"]);
    expect([...result.tabs]).toEqual([["s1", "tab-1"]]);
  });

  it("ignores another agent's persistent connection with the same definition", () => {
    const result = exitedAgentSessions(
      "agent",
      [session("s1", { definitionId: "d1" })],
      new Map([["other:d1", "tab-1"]])
    );
    expect(result.ids.size).toBe(0);
  });

  it("counts a session the agent reports exited, with no tab", () => {
    const result = exitedAgentSessions("agent", [session("s1", { status: "exited" })], new Map());
    expect([...result.ids]).toEqual(["s1"]);
    expect(result.tabs.size).toBe(0);
  });
});
