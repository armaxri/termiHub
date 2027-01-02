/** A deleted agent hides while its Undo window runs (#10132). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { hiddenRemoteAgents } from "@/store/hiddenWhileDeleting";
import { resetHiddenSets } from "@/utils/hiddenItems";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import {
  DEFAULT_AGENT_SETTINGS,
  type RemoteAgentDefinition,
  type SavedConnection,
} from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

// A stand-in agent row.
vi.mock("./AgentNode", () => ({
  AgentNode: function StubAgentNode({ agent }: { agent: RemoteAgentDefinition }) {
    return React.createElement("button", {
      role: "treeitem",
      "data-agent-row": agent.id,
      "data-testid": `agent-row-${agent.id}`,
    });
  },
}));

function makeConnection(id: string): SavedConnection {
  return {
    id,
    name: `Connection ${id}`,
    folderId: null,
    config: { type: "local", config: {} } as SavedConnection["config"],
  };
}

function makeAgent(id: string): RemoteAgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    config: { host: "10.0.0.1", port: 22, username: "user", authMethod: "password" },
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
  };
}

setupConnectionsRegion();
setupSettingsRegion();
setupAgentsRegion();

describe("ConnectionList — an agent inside its delete's Undo window (#10132)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetHiddenSets();
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: true,
    });
    seedConnectionsRegion({ connections: [makeConnection("c1")] });
    seedAgentsRegion({ remoteAgents: [makeAgent("a1"), makeAgent("a2")] });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });
    await flushAsync();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetHiddenSets();
  });

  const row = (id: string) => container.querySelector(`[data-testid="agent-row-${id}"]`);

  it("hides the agent at once and shows it again on Undo", () => {
    act(() => hiddenRemoteAgents.getState().hide("a1"));
    expect(row("a1")).toBeNull();
    expect(row("a2")).not.toBeNull();
    act(() => hiddenRemoteAgents.getState().show("a1"));
    expect(row("a1")).not.toBeNull();
  });
});
