/** #7124: the agent delete confirm says what stays on the host. */
import { describe, it, expect } from "vitest";
import { agentDeleteLeavesRunning, remoteAgentDeleteMessage } from "./agentDeleteMessages";

const config = { host: "build-box", port: 22, username: "u", authMethod: "key" as const };
const connected = { connectionState: "connected" as const, config };
const none = { backgroundSessions: 0, tunnels: 0, services: 0 };

describe("remoteAgentDeleteMessage (#7124)", () => {
  it("counts what keeps running out of reach, and offers to stop it first", () => {
    const msg = remoteAgentDeleteMessage(connected, {
      backgroundSessions: 3,
      tunnels: 0,
      services: 1,
    });
    expect(msg).toBe(
      "3 background sessions and 1 service keep running on build-box, and termiHub can no " +
        "longer reach them. The agent stays installed there. Deleting it also disconnects it. " +
        "Stop and delete ends them first. This cannot be undone."
    );
  });

  it("counts tunnels as services and uses the singular for one", () => {
    expect(remoteAgentDeleteMessage(connected, { ...none, tunnels: 1 })).toContain(
      "1 service keeps running on build-box, and termiHub can no longer reach it."
    );
    expect(remoteAgentDeleteMessage(connected, { ...none, tunnels: 1, services: 1 })).toContain(
      "2 services keep running"
    );
  });

  it("says only that the agent stays installed when nothing runs", () => {
    const msg = remoteAgentDeleteMessage(connected, none);
    expect(msg).toContain("The agent stays installed on build-box.");
    expect(msg).not.toContain("Stop and delete");
  });

  it("cannot count for a disconnected agent, but still says what stays", () => {
    const msg = remoteAgentDeleteMessage({ connectionState: "disconnected", config }, null);
    expect(msg).toBe(
      "Whatever it runs on build-box keeps running there, and the agent stays installed there. " +
        "This cannot be undone."
    );
  });

  it("agentDeleteLeavesRunning is true only for a counted, non-empty impact", () => {
    expect(agentDeleteLeavesRunning(null)).toBe(false);
    expect(agentDeleteLeavesRunning(none)).toBe(false);
    expect(agentDeleteLeavesRunning({ ...none, backgroundSessions: 1 })).toBe(true);
  });
});
