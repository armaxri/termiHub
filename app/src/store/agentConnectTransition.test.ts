/**
 * The transition into "connected" per this window's agent events (#7483).
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  resetAgentConnectTransitionsForTest,
  takeAgentConnectTransition,
} from "./agentConnectTransition";

const ID = "agent-1";

describe("takeAgentConnectTransition (#7483)", () => {
  beforeEach(() => resetAgentConnectTransitionsForTest());

  it("counts the first 'connected' event although the region reads 'connected'", () => {
    expect(takeAgentConnectTransition(ID, "connected", "connected")).toBe(true);
  });

  it("does not count a repeat 'connected' event", () => {
    takeAgentConnectTransition(ID, "connected", "connecting");
    expect(takeAgentConnectTransition(ID, "connected", "connected")).toBe(false);
  });

  it("counts a reconnect whose fold reached the region first", () => {
    takeAgentConnectTransition(ID, "connected", "connecting");
    takeAgentConnectTransition(ID, "reconnecting", "connected");
    expect(takeAgentConnectTransition(ID, "connected", "connected")).toBe(true);
  });

  it("counts a connect the region had not seen yet", () => {
    takeAgentConnectTransition(ID, "connected", "connecting");
    expect(takeAgentConnectTransition(ID, "connected", "disconnected")).toBe(true);
  });

  it("is never a connect for any other state", () => {
    for (const state of ["connecting", "reconnecting", "disconnected"] as const) {
      expect(takeAgentConnectTransition(ID, state, "disconnected")).toBe(false);
    }
  });

  it("keeps agents apart", () => {
    takeAgentConnectTransition(ID, "connected", "connecting");
    expect(takeAgentConnectTransition("agent-2", "connected", "connected")).toBe(true);
  });
});
