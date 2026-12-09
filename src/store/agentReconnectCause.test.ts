import { describe, it, expect, beforeEach } from "vitest";
import {
  agentReconnectCause,
  recordAgentReconnectCause,
  resetAgentReconnectCauses,
} from "./agentReconnectCause";

describe("agentReconnectCause (#7125)", () => {
  beforeEach(() => resetAgentReconnectCauses());

  it("keeps the error a reconnecting event carries", () => {
    recordAgentReconnectCause("a", "reconnecting", "reset by peer");
    expect(agentReconnectCause("a")).toBe("reset by peer");
    expect(agentReconnectCause("b")).toBeUndefined();
  });

  it("forgets it when the agent leaves reconnecting", () => {
    recordAgentReconnectCause("a", "reconnecting", "reset by peer");
    recordAgentReconnectCause("a", "connected");
    expect(agentReconnectCause("a")).toBeUndefined();
  });

  it("forgets an old cause on a reconnect without one", () => {
    recordAgentReconnectCause("a", "reconnecting", "reset by peer");
    recordAgentReconnectCause("a", "reconnecting", "  ");
    expect(agentReconnectCause("a")).toBeUndefined();
  });
});
