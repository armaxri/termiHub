/**
 * Whether a connected agent's saved connections have loaded since its latest
 * connect (#7453): the agent row tells "still loading" apart from "loaded, none".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  agentListLoad,
  markAgentListFailed,
  markAgentListLoaded,
  markAgentListLoading,
  resetAgentListLoadsForTest,
} from "./agentListLoad";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import type { AgentDefinitionInfo } from "@/services/api";

const AGENT_ID = "agent-list-load";

function def(id: string): AgentDefinitionInfo {
  return { id, name: id, sessionType: "shell", config: {}, persistent: false, folderId: null };
}

setupAgentsRegion();

describe("agentListLoad (#7453)", () => {
  beforeEach(() => resetAgentListLoadsForTest());
  afterEach(() => {
    resetAgentListLoadsForTest();
    vi.useRealTimers();
  });

  it("knows nothing about an agent it was never told about", () => {
    expect(agentListLoad(AGENT_ID)).toBeUndefined();
  });

  it("is loading from the connect until the list arrives", () => {
    markAgentListLoading(AGENT_ID);
    expect(agentListLoad(AGENT_ID)).toBe("loading");
  });

  it("is loaded at once when the agent has no saved connections", () => {
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 0);
    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });

  it("stays loading until the loaded connections reach the sidebar's view", () => {
    seedAgentsRegion({ agentDefinitions: { [AGENT_ID]: [] }, agentFolders: { [AGENT_ID]: [] } });
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 2);
    // The list came back with two entries, but the view still shows none.
    expect(agentListLoad(AGENT_ID)).toBe("loading");
    seedAgentsRegion({ agentDefinitions: { [AGENT_ID]: [def("a"), def("b")] } });
    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });

  it("does not wait forever for a view that never shows the entries", () => {
    vi.useFakeTimers();
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 1);
    expect(agentListLoad(AGENT_ID)).toBe("loading");
    vi.advanceTimersByTime(10_000);
    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });

  it("is loaded at once when the view already shows the entries", () => {
    seedAgentsRegion({ agentDefinitions: { [AGENT_ID]: [def("a")] } });
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 1);
    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });

  it("records a failed load", () => {
    markAgentListLoading(AGENT_ID);
    markAgentListFailed(AGENT_ID);
    expect(agentListLoad(AGENT_ID)).toBe("failed");
  });

  it("keeps a loaded list loaded when a later refresh fails", () => {
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 0);
    markAgentListFailed(AGENT_ID);
    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });

  it("starts over on the next connect", () => {
    markAgentListLoading(AGENT_ID);
    markAgentListLoaded(AGENT_ID, 0);
    markAgentListLoading(AGENT_ID);
    expect(agentListLoad(AGENT_ID)).toBe("loading");
  });
});
