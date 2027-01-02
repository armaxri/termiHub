/**
 * Regression tests for the resize handle --resizable class.
 *
 * There is a single resize handle level left:
 * - Outer (sidebar-outer-separator): between Connections and the entire Remote Agents section.
 *   Resizable whenever connections is expanded and experimental features are enabled.
 *
 * The former inner handles between individual agents were removed with #2116:
 * the agent list now scrolls, with every agent at its natural content height,
 * so there is no fixed height for a splitter to apportion between them.
 */
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("./AgentNode", () => ({
  AgentNode: ({
    agent,
    style,
    sectionRef,
  }: {
    agent: RemoteAgentDefinition;
    style?: React.CSSProperties;
    sectionRef?: (el: HTMLDivElement | null) => void;
  }) =>
    React.createElement("div", {
      ref: sectionRef,
      "data-testid": `agent-node-${agent.id}`,
      style,
    }),
}));

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Test Agent",
    config: {
      host: "10.0.0.1",
      port: 22,
      username: "user",
      authMethod: "password",
    },
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  };
}

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  experimentalFeaturesEnabled: true,
};

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();
setupAgentsRegion();

describe("ConnectionList – outer resize handle (connections vs remote agents)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("outer separator is present when experimental features are enabled", () => {
    seedAgentsRegion({ remoteAgents: [makeAgent()] });

    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });

    expect(container.querySelector('[data-testid="sidebar-outer-separator"]')).toBeTruthy();
  });

  it("outer separator is the shared resize handle when connections is expanded (#10050)", () => {
    seedAgentsRegion({ remoteAgents: [makeAgent()] });

    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });

    const sep = container.querySelector('[data-testid="sidebar-outer-separator"]');
    // One look for every docked edge: the sidebar edge's and Transfers' `.resize-handle`.
    expect(sep?.classList.contains("resize-handle")).toBe(true);
    expect(sep?.getAttribute("role")).toBe("separator");
    expect(sep?.getAttribute("aria-orientation")).toBe("horizontal");
    expect(sep?.getAttribute("tabindex")).toBe("0");
  });

  it("outer separator hints that a double-click evens out the sections (#10068)", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent()] });

    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });

    const sep = container.querySelector<HTMLElement>('[data-testid="sidebar-outer-separator"]')!;
    await act(async () => sep.focus());
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toContain("Drag to resize, double-click to even out");
    expect(sep.hasAttribute("title")).toBe(false);
  });

  it("outer separator is resizable regardless of whether the agent is expanded", () => {
    seedAgentsRegion({ remoteAgents: [makeAgent({ isExpanded: false })] });

    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });

    const sep = container.querySelector('[data-testid="sidebar-outer-separator"]');
    expect(sep?.classList.contains("resize-handle")).toBe(true);
  });
});

describe("ConnectionList – no inner resize handles between agents (#2116)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders no inner separator even between two expanded agents (scroll model)", () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "a1", isExpanded: true }),
        makeAgent({ id: "a2", isExpanded: true }),
      ],
    });

    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });

    expect(container.querySelector('[data-testid="sidebar-group-separator-0"]')).toBeNull();
  });
});
