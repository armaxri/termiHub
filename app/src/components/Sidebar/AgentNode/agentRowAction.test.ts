/**
 * The agent header's one action by state (#8251, #8257): a connected agent
 * that needs an update before it works offers Update agent… (#8268).
 */
import { describe, expect, it } from "vitest";
import { AGENT_CONNECTED_ITEMS, AGENT_ROW_ACTIONS, agentRowActionKind } from "./agentRowAction";
import type { AgentRowPresentation } from "./agentRowPresentation";

const CONNECTED: AgentRowPresentation = { tone: "connected", label: "Connected", action: null };

function connected(updateRequired: boolean) {
  return {
    isConnected: true,
    isConnecting: false,
    isReconnecting: false,
    isDisconnected: false,
    rowPresentation: CONNECTED,
    updateRequired,
  };
}

describe("agentRowActionKind", () => {
  it("offers Update agent… on a connected agent that needs an update before it works", () => {
    expect(agentRowActionKind(connected(true))).toBe("update");
    expect(AGENT_ROW_ACTIONS.update.label).toBe("Update agent…");
    expect(AGENT_ROW_ACTIONS.update.testId("a1")).toBe("agent-update-required-a1");
  });

  it("offers New connection on a working connected agent", () => {
    expect(agentRowActionKind(connected(false))).toBe("new-connection");
  });

  it("never offers the update while the agent is not connected", () => {
    const view = {
      ...connected(true),
      isConnected: false,
      isDisconnected: true,
      rowPresentation: { tone: "disabled", label: "Not connected", action: "connect" } as const,
    };
    expect(agentRowActionKind(view)).toBe("connect");
  });
});

describe("AGENT_CONNECTED_ITEMS (#8522)", () => {
  it("draws Running sessions… and New shell session apart", () => {
    expect(AGENT_CONNECTED_ITEMS.runningSessions.Icon).not.toBe(
      AGENT_CONNECTED_ITEMS.newShell.Icon
    );
  });

  it("gives every item its own glyph", () => {
    const icons = Object.values(AGENT_CONNECTED_ITEMS).map((item) => item.Icon);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("says how Disconnect and Shut down agent… differ", () => {
    const { disconnect, shutdown } = AGENT_CONNECTED_ITEMS;
    expect(disconnect.description).toMatch(/agent keeps running/);
    expect(shutdown.description).toMatch(/Stops the agent on the host/);
    expect(disconnect.description).not.toBe(shutdown.description);
  });
});
