/**
 * The real `agent-state-change` handler keeps the off-row signs of a failed
 * agent (#7128): a reconnect that gave up while Connections is not showing
 * raises one failure toast naming the agent and marks it failed; a user
 * Disconnect does neither.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({ version: "1", externalConnectionFiles: [], powerMonitoringEnabled: true })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

import type { RemoteAgentDefinition } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetAgentDisconnectIntentsForTest } from "@/store/agentDisconnectIntent";
import { useAgentFailures } from "@/components/Sidebar/agentAttention";
import { handleAgentStateChange, type AgentEndReason } from "./agentStateHandlers";

const AGENT = "agent-1";

setupAgentsRegion();

describe("handleAgentStateChange off-row attention (#7128)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    resetAgentDisconnectIntentsForTest();
    useAgentFailures.setState({ dropped: [], seen: [] });
    vi.spyOn(toast, "failure").mockReturnValue("t");
    vi.spyOn(toast, "dismiss").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function seedAgent(connectionState: RemoteAgentDefinition["connectionState"]): void {
    seedAgentsRegion({
      remoteAgents: [{ id: AGENT, name: "Build Box", connectionState } as RemoteAgentDefinition],
    });
  }

  async function agentEvent(state: string, error?: string, reason?: AgentEndReason) {
    await handleAgentStateChange(
      { session_id: AGENT, state, ...(error ? { error } : {}), ...(reason ? { reason } : {}) },
      { listAgentSessions: vi.fn(() => Promise.resolve([])), getAllTabs: () => [] }
    );
  }

  it("toasts once when a reconnect gives up off-screen", async () => {
    seedAgent("reconnecting");
    await agentEvent("disconnected", "connection refused");
    expect(toast.failure).toHaveBeenCalledTimes(1);
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Lost the connection to “Build Box”",
        reason: "connection refused",
        // Reconnect is the action, Show agent the link (#9167).
        action: expect.objectContaining({ label: "Reconnect" }),
        link: expect.objectContaining({ label: "Show agent" }),
      })
    );
    expect(useAgentFailures.getState().dropped).toEqual([AGENT]);
  });

  it("does not toast or mark a user Disconnect", async () => {
    seedAgent("connected");
    await agentEvent("disconnected", undefined, "user");
    expect(toast.failure).not.toHaveBeenCalled();
    expect(useAgentFailures.getState().dropped).toEqual([]);
  });

  it("clears the mark once the agent connects again", async () => {
    seedAgent("reconnecting");
    await agentEvent("disconnected", "connection refused");
    seedAgent("disconnected");
    await agentEvent("connecting");
    expect(useAgentFailures.getState().dropped).toEqual([]);
    expect(toast.dismiss).toHaveBeenCalledWith(`agent-lost-${AGENT}`);
  });
});
