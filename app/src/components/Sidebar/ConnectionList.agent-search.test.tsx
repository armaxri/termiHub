/**
 * Regression tests for #2485: the Remote Agents sidebar search must match an
 * agent by its own name/label — not only by its saved-connection definitions.
 *
 * Searching a case-insensitive substring of an agent's label (e.g. `dev0`
 * matching "Dev Agent (dev0)") must surface that agent with its full tree, and
 * hide agents that match neither by name nor by a child connection. Previously
 * `agentFilterQuery` was threaded only *into* each `AgentNode` to filter its
 * contents; it never narrowed *which* agents rendered, so an agent whose name
 * matched (but with no matching child connection) was never isolated.
 */
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

// Mock AgentNode to a leaf div that records the filterQuery it received, so the
// test can assert both which agents render and whether an agent surfaced by a
// name match is shown with its full (unfiltered) tree.
vi.mock("./AgentNode", () => ({
  AgentNode: ({
    agent,
    filterQuery,
    highlightQuery,
    sectionRef,
  }: {
    agent: RemoteAgentDefinition;
    filterQuery?: string;
    highlightQuery?: string;
    sectionRef?: (el: HTMLDivElement | null) => void;
  }) =>
    React.createElement("div", {
      ref: sectionRef,
      "data-testid": `agent-node-${agent.id}`,
      "data-filter-query": filterQuery ?? "",
      "data-highlight-query": highlightQuery ?? "",
    }),
}));

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Test Agent",
    config: { host: "10.0.0.1", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  };
}

function makeDef(overrides: Partial<AgentDefinitionInfo> = {}): AgentDefinitionInfo {
  return {
    id: "def-1",
    name: "a connection",
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...overrides,
  };
}

function makeAgentFolder(overrides: Partial<AgentFolderInfo> = {}): AgentFolderInfo {
  return { id: "af-1", name: "Folder", parentId: null, isExpanded: false, ...overrides };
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

async function render() {
  await act(async () => {
    root.render(
      React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(ConnectionList),
      })
    );
  });
  await flushAsync();
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The one filter of the view: saved and agent connections alike. */
function agentFilterInput(): HTMLInputElement {
  return container.querySelector('[data-testid="connection-filter-input"]') as HTMLInputElement;
}

setupSettingsRegion();
setupAgentsRegion();

describe("ConnectionList — Remote Agents search by agent name (#2485)", () => {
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

  it("surfaces an agent whose label matches the query and hides the rest", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" }),
        makeAgent({ id: "agent-prod", name: "Prod Agent" }),
      ],
    });
    await render();

    typeInto(agentFilterInput(), "dev0");

    expect(container.querySelector('[data-testid="agent-node-agent-dev0"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="agent-node-agent-prod"]')).toBeNull();
  });

  it("matches the agent label case-insensitively", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" }),
        makeAgent({ id: "agent-prod", name: "Prod Agent" }),
      ],
    });
    await render();

    typeInto(agentFilterInput(), "DEV0");

    expect(container.querySelector('[data-testid="agent-node-agent-dev0"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="agent-node-agent-prod"]')).toBeNull();
  });

  it("shows the full tree (no content filter) for an agent surfaced by a name match", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" })],
    });
    await render();

    typeInto(agentFilterInput(), "dev0");

    const node = container.querySelector('[data-testid="agent-node-agent-dev0"]');
    // A name-matched agent is shown whole: the content filter is not applied.
    expect(node?.getAttribute("data-filter-query")).toBe("");
  });

  it("still surfaces an agent by a matching child connection (definition) name", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-a", name: "Alpha" }),
        makeAgent({ id: "agent-b", name: "Beta" }),
      ],
      agentDefinitions: {
        "agent-a": [makeDef({ id: "def-a", name: "dev0-database" })],
        "agent-b": [makeDef({ id: "def-b", name: "unrelated" })],
      },
    });
    await render();

    typeInto(agentFilterInput(), "dev0");

    // agent-a has a matching definition → shown, and its content filter is active.
    const nodeA = container.querySelector('[data-testid="agent-node-agent-a"]');
    expect(nodeA).not.toBeNull();
    expect(nodeA?.getAttribute("data-filter-query")).toBe("dev0");
    // agent-b matches neither by name nor by any definition → hidden.
    expect(container.querySelector('[data-testid="agent-node-agent-b"]')).toBeNull();
  });

  it("shows an empty state when no agent matches the query", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" }),
        makeAgent({ id: "agent-prod", name: "Prod Agent" }),
      ],
    });
    await render();

    typeInto(agentFilterInput(), "zzz-nothing");

    expect(container.querySelector('[data-testid="agent-node-agent-dev0"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-node-agent-prod"]')).toBeNull();
    // Said once, for the whole view.
    // The one no-results state (#7904): the line, then Clear search.
    const empty = container.querySelector('[data-testid="connections-filter-empty"]');
    expect(empty?.querySelector(".ui-empty__title")?.textContent).toBe(
      "No connections match “zzz-nothing”."
    );
    expect(
      empty?.querySelector('[data-testid="connections-filter-empty-clear"]')?.textContent
    ).toBe("Clear search");
  });

  it("does not say nothing matches while an agent's connection matches", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent({ id: "agent-a", name: "Alpha" })],
      agentDefinitions: {
        "agent-a": [
          makeDef({ id: "def-a", name: "Bench shell", description: "Lab bench console" }),
        ],
      },
    });
    await render();

    typeInto(agentFilterInput(), "bench console");

    expect(container.querySelector('[data-testid="agent-node-agent-a"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="connections-filter-empty"]')).toBeNull();
    expect(container.textContent).not.toContain("No connections match");
  });

  it("hides Saved while only an agent's connection matches (#6342, #8175)", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent({ id: "agent-a", name: "Alpha" })],
      agentDefinitions: {
        "agent-a": [
          makeDef({ id: "def-a", name: "Bench shell", description: "Lab bench console" }),
        ],
      },
    });
    await render();
    const saved = () =>
      container.querySelector<HTMLElement>('[data-testid="connection-list-group-connections"]')!;
    expect(saved().style.display).toBe("");

    typeInto(agentFilterInput(), "bench console");

    // A section the search filters to zero hides, as in every view.
    expect(saved().style.display).toBe("none");
    expect(container.textContent).not.toContain("No saved connections match");

    typeInto(agentFilterInput(), "");
    expect(saved().style.display).toBe("");
  });

  it("hides Saved and Remote agents when nothing matches (#8175)", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent({ id: "agent-a", name: "Alpha" })] });
    await render();
    const agents = () =>
      container
        .querySelector('[data-testid="sidebar-group-header-remote-agents"]')!
        .closest<HTMLElement>(".connection-list__remote-agents")!;
    const saved = () =>
      container.querySelector<HTMLElement>('[data-testid="connection-list-group-connections"]')!;

    typeInto(agentFilterInput(), "zzz-nothing");

    expect(saved().style.display).toBe("none");
    expect(agents().style.display).toBe("none");
    expect(container.querySelector('[data-testid="connections-filter-empty"]')).not.toBeNull();
    // The block says it; the count beside the field gives way.
    expect(container.querySelector('[data-testid="connection-filter-count"]')?.textContent).toBe(
      ""
    );

    typeInto(agentFilterInput(), "");
    expect(agents().style.display).toBe("");
  });

  it("has one filter for saved and agent connections", async () => {
    seedAgentsRegion({ remoteAgents: [makeAgent()] });
    await render();

    expect(container.querySelectorAll('input[type="search"], input').length).toBe(1);
    expect(container.querySelector('[data-testid="agent-filter-input"]')).toBeNull();
  });

  it("renders all agents when the query is empty", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" }),
        makeAgent({ id: "agent-prod", name: "Prod Agent" }),
      ],
    });
    await render();

    expect(container.querySelector('[data-testid="agent-node-agent-dev0"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="agent-node-agent-prod"]')).not.toBeNull();
  });

  it("surfaces an agent by a matching folder name, filtering its tree (#6848)", async () => {
    seedAgentsRegion({
      remoteAgents: [
        makeAgent({ id: "agent-a", name: "Alpha" }),
        makeAgent({ id: "agent-b", name: "Beta" }),
      ],
      agentFolders: {
        "agent-a": [makeAgentFolder({ id: "af-lab", name: "Lab racks" })],
        "agent-b": [makeAgentFolder({ id: "af-other", name: "Other" })],
      },
    });
    await render();

    typeInto(agentFilterInput(), "racks");

    const nodeA = container.querySelector('[data-testid="agent-node-agent-a"]');
    expect(nodeA).not.toBeNull();
    expect(nodeA?.getAttribute("data-filter-query")).toBe("racks");
    expect(container.querySelector('[data-testid="agent-node-agent-b"]')).toBeNull();
    expect(container.querySelector('[data-testid="connections-filter-empty"]')).toBeNull();
  });

  it("counts agent folder matches in the match count (#6848)", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent({ id: "agent-a", name: "Alpha" })],
      agentFolders: {
        "agent-a": [
          makeAgentFolder({ id: "af-lab", name: "Lab" }),
          makeAgentFolder({ id: "af-bench", name: "Lab bench", parentId: "af-lab" }),
        ],
      },
      agentDefinitions: {
        "agent-a": [
          makeDef({ id: "def-1", name: "lab console", folderId: "af-bench" }),
          makeDef({ id: "def-2", name: "shell", folderId: "af-bench" }),
        ],
      },
    });
    await render();
    const count = container.querySelector('[data-testid="connection-filter-count"]')!;

    // Two folders and the one connection whose own name matches; "shell" is
    // shown inside a matched folder but not counted.
    typeInto(agentFilterInput(), "lab");
    expect(count.textContent).toBe("3 matches");
  });

  it("passes the query for highlighting, also to a name-matched agent (#6848)", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent({ id: "agent-dev0", name: "Dev Agent (dev0)" })],
    });
    await render();

    typeInto(agentFilterInput(), " DEV0 ");

    const node = container.querySelector('[data-testid="agent-node-agent-dev0"]');
    expect(node?.getAttribute("data-filter-query")).toBe("");
    expect(node?.getAttribute("data-highlight-query")).toBe("dev0");
  });
});
