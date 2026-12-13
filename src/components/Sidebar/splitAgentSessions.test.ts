import { describe, it, expect } from "vitest";
import type { AgentSessionInfo } from "@/services/api";
import { splitAgentSessions } from "./splitAgentSessions";

function session(sessionId: string): AgentSessionInfo {
  return { sessionId, title: sessionId, type: "shell", status: "running", attached: false };
}

describe("splitAgentSessions (#7484)", () => {
  it("keeps the input array when no session is disconnected", () => {
    const sessions = [session("a"), session("b")];
    const groups = splitAgentSessions(sessions, new Set());
    expect(groups.live).toBe(sessions);
    expect(groups.ordered).toBe(sessions);
    expect(groups.disconnected).toEqual([]);
  });

  it("moves disconnected sessions after the live ones, keeping their order", () => {
    const groups = splitAgentSessions(
      [session("a"), session("b"), session("c"), session("d")],
      new Set(["a", "c"])
    );
    expect(groups.live.map((s) => s.sessionId)).toEqual(["b", "d"]);
    expect(groups.disconnected.map((s) => s.sessionId)).toEqual(["a", "c"]);
    expect(groups.ordered.map((s) => s.sessionId)).toEqual(["b", "d", "a", "c"]);
  });
});
