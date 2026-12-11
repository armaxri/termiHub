import { describe, it, expect, vi, beforeEach } from "vitest";

const toastInfo = vi.fn();
vi.mock("@/components/ui/Toast", () => ({
  toast: { info: (...args: unknown[]) => toastInfo(...args) },
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
vi.mock("@/store/layoutSelectors", () => ({ getAllTabsAcrossGroupTrees: () => [] }));

import {
  AGENT_CHANGES_UNAVAILABLE_TOAST_ID,
  agentChangesUnavailableReason,
  agentIdOfTab,
  isAgentReconnecting,
  isBlockedFileAction,
  refuseAgentChangeWhileReconnecting,
} from "./agentReconnectingGate";

describe("what the UI offers for a reconnecting agent (#7346)", () => {
  beforeEach(() => toastInfo.mockReset());

  it("knows a reconnecting agent by its id and state only", () => {
    const agents = [
      { id: "a", connectionState: "reconnecting" as const },
      { id: "b", connectionState: "connected" as const },
    ];
    expect(isAgentReconnecting(agents, "a")).toBe(true);
    expect(isAgentReconnecting(agents, "b")).toBe(false);
    expect(isAgentReconnecting(agents, "gone")).toBe(false);
    // A direct session has no agent.
    expect(isAgentReconnecting(agents, null)).toBe(false);
  });

  it("reads a tab's agent from its config", () => {
    expect(agentIdOfTab({ config: { type: "remote-session", config: { agentId: "a" } } })).toBe(
      "a"
    );
    expect(agentIdOfTab({ config: { type: "ssh", config: { host: "h" } } })).toBeNull();
    expect(agentIdOfTab(null)).toBeNull();
  });

  it("blocks exactly the file actions the backend refuses (#7318)", () => {
    for (const action of [
      "cut",
      "paste",
      "moveTo",
      "copyTo",
      "rename",
      "permissions",
      "owner",
      "symlink",
      "delete",
      "newFolder",
    ]) {
      expect(isBlockedFileAction(action), action).toBe(true);
    }
    // Reading, and what only touches this computer or queues safely, stays.
    for (const action of ["edit", "download", "copy", "copyName", "copyPath", "vscode"]) {
      expect(isBlockedFileAction(action), action).toBe(false);
    }
  });

  it("stops a blocked action with one replaceable notice", () => {
    expect(refuseAgentChangeWhileReconnecting(true)).toBe(true);
    expect(refuseAgentChangeWhileReconnecting(true)).toBe(true);
    expect(toastInfo).toHaveBeenCalledTimes(2);
    for (const call of toastInfo.mock.calls) {
      expect(call).toEqual([
        agentChangesUnavailableReason(),
        { id: AGENT_CHANGES_UNAVAILABLE_TOAST_ID },
      ]);
    }
  });

  it("lets the action through, silently, while the agent is connected", () => {
    expect(refuseAgentChangeWhileReconnecting(false)).toBe(false);
    expect(toastInfo).not.toHaveBeenCalled();
  });
});
