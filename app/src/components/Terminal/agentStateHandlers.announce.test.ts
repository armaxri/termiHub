/**
 * The real `agent-state-change` handler feeds the app-level announcer (#6595):
 * an unexpected agent drop is spoken, a user Disconnect is not.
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
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import {
  markAgentDisconnectIntent,
  resetAgentDisconnectIntentsForTest,
} from "@/store/agentDisconnectIntent";
import {
  ANNOUNCE_COALESCE_MS,
  onAnnouncement,
  resetAnnouncerForTest,
  type ComposedAnnouncement,
} from "@/services/announcer";
import { handleAgentStateChange, type AgentEndReason } from "./agentStateHandlers";

const AGENT = "agent-1";

setupAgentsRegion();

describe("handleAgentStateChange announcements (#6595)", () => {
  let spoken: ComposedAnnouncement[];

  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState(useAppStore.getInitialState());
    resetAgentDisconnectIntentsForTest();
    resetAnnouncerForTest();
    spoken = [];
    onAnnouncement((a) => spoken.push(a));
    // The connected-refresh path is not under test here.
    useAppStore.setState({ refreshAgentSessions: vi.fn(() => Promise.resolve()) as never });
  });

  afterEach(() => {
    resetAnnouncerForTest();
    vi.useRealTimers();
  });

  function seedAgent(connectionState: RemoteAgentDefinition["connectionState"]): void {
    seedAgentsRegion({
      remoteAgents: [{ id: AGENT, name: "edge", connectionState } as RemoteAgentDefinition],
    });
  }

  async function agentEvent(state: string, reason?: AgentEndReason): Promise<void> {
    await handleAgentStateChange(
      { session_id: AGENT, state, ...(reason ? { reason } : {}) },
      { listAgentSessions: vi.fn(() => Promise.resolve([])), getAllTabs: () => [] }
    );
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
  }

  it("speaks an unexpected drop", async () => {
    seedAgent("connected");
    await agentEvent("reconnecting");
    expect(spoken).toEqual([
      { message: "Lost connection to edge, reconnecting.", politeness: "assertive" },
    ]);
  });

  it("stays silent when the user disconnected the agent", async () => {
    seedAgent("connected");
    markAgentDisconnectIntent(AGENT);
    await agentEvent("disconnected");
    seedAgent("connected");
    await agentEvent("disconnected", "user");
    expect(spoken).toEqual([]);
  });

  it("stays silent while a coordinated update owns the reconnect", async () => {
    seedAgent("connected");
    useAppStore.setState({
      agentUpdatePending: {
        [AGENT]: { requestedByVersion: "2.0.0", estimatedRestartSecs: 5, since: 0 },
      },
    });
    await agentEvent("reconnecting");
    expect(spoken).toEqual([]);
  });
});
