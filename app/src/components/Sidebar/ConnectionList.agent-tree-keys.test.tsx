/**
 * The saved-connections tree and the Remote agents tree read as one list
 * (#8593): Down from the saved tree's last row goes on to the first agent,
 * the Remote agents section is a `tree`, and its agents share one roving
 * Tab stop handed out by ConnectionList.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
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
import { useAgentSectionStop } from "./AgentNode/agentSectionRoving";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

// A stand-in agent: its header row reads the section's Tab stop, as the real
// AgentNode's does.
vi.mock("./AgentNode", () => ({
  AgentNode: function StubAgentNode({ agent }: { agent: RemoteAgentDefinition }) {
    const { stop, setActive } = useAgentSectionStop(agent.id);
    return React.createElement("button", {
      role: "treeitem",
      "data-agent-row": agent.id,
      "data-testid": `agent-row-${agent.id}`,
      tabIndex: stop === "header" ? 0 : -1,
      onFocus: () => setActive("header"),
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

describe("ConnectionList — saved and agent trees as one list (#8593)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: true,
    });
    seedConnectionsRegion({ connections: [makeConnection("c1"), makeConnection("c2")] });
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
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

  function keydown(el: Element, key: string) {
    act(() => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }

  it("names the Remote agents section a tree", () => {
    const section = q("remote-agents-scroll");
    expect(section.getAttribute("role")).toBe("tree");
    expect(section.getAttribute("aria-label")).toBe("Remote agents");
  });

  it("gives the section one Tab stop, on the first agent until another is focused", () => {
    expect(q("agent-row-a1").getAttribute("tabindex")).toBe("0");
    expect(q("agent-row-a2").getAttribute("tabindex")).toBe("-1");
    act(() => q("agent-row-a2").focus());
    expect(q("agent-row-a1").getAttribute("tabindex")).toBe("-1");
    expect(q("agent-row-a2").getAttribute("tabindex")).toBe("0");
  });

  it("Down from the saved tree's last row goes on to the first agent", () => {
    const last = q("connection-item-c2");
    act(() => last.focus());
    keydown(last, "ArrowDown");
    expect(document.activeElement).toBe(q("agent-row-a1"));
  });

  it("Down from another saved row stays in the saved tree", () => {
    const first = q("connection-item-c1");
    act(() => first.focus());
    keydown(first, "ArrowDown");
    expect(document.activeElement).toBe(q("connection-item-c2"));
  });
});
