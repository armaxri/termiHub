/**
 * An agent surfaced by a search match (#9468): collapsed, it shows expanded
 * under the filter as a matching folder does, and goes back to its stored
 * state once the filter clears; offline, it names the matches it holds and
 * how to open them instead of a bare header under a count that includes them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: () => "" } },
}));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
  disconnectAgent: vi.fn(() => Promise.resolve()),
  shutdownAgent: vi.fn(() => Promise.resolve(0)),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

// Passthrough Tooltip so the isolated render needs no app-root TooltipProvider.
// The row menu's "…" button imports its Tooltip directly (#7966).
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    Tooltip: ({ children }: { children: React.ReactNode }) => children,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
      promise: vi.fn(),
    },
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: vi.fn(() =>
    Promise.resolve({ usedStoredCredential: false, password: null })
  ),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

const AGENT_ID = "agent-search-expand-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Test Agent",
    config: {
      host: "host.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      password: "secret",
    },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes: [],
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
    ...overrides,
  };
}

function makeDef(overrides: Partial<AgentDefinitionInfo> = {}): AgentDefinitionInfo {
  return {
    id: "def-1",
    name: "web prod",
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<AgentFolderInfo> = {}): AgentFolderInfo {
  return { id: "f-1", name: "Folder", parentId: null, isExpanded: false, ...overrides };
}

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();

describe("AgentNode — an agent surfaced by a search match (#9468)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const q = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  function seed(
    agent: RemoteAgentDefinition,
    folders: AgentFolderInfo[],
    defs: AgentDefinitionInfo[]
  ) {
    seedAgentsRegion({
      remoteAgents: [agent],
      agentFolders: { [AGENT_ID]: folders },
      agentDefinitions: { [AGENT_ID]: defs },
    });
  }

  function render(agent: RemoteAgentDefinition, filterQuery: string): void {
    act(() => {
      root.render(React.createElement(AgentNode, { agent, filterQuery }));
    });
  }

  const header = () => q(`agent-row-${AGENT_ID}`)?.closest("[aria-expanded]") ?? null;

  it("shows a collapsed connected agent's matching rows, and collapses again once the filter clears", () => {
    const agent = makeAgent({ isExpanded: false });
    seed(
      agent,
      [makeFolder({ id: "f-web", name: "Racks" })],
      [
        makeDef({ id: "d-web", name: "web prod" }),
        makeDef({ id: "d-nested", name: "web nested", folderId: "f-web" }),
        makeDef({ id: "d-db", name: "db" }),
      ]
    );

    render(agent, "web");
    expect(q("agent-definition-d-web")).not.toBeNull();
    // Inside a folder too: the folder force-expands as before.
    expect(q("agent-definition-d-nested")).not.toBeNull();
    expect(q("agent-definition-d-db")).toBeNull();
    expect(header()?.getAttribute("aria-expanded")).toBe("true");

    // The stored state is untouched, so clearing the filter restores it.
    render(agent, "");
    expect(q("agent-definition-d-web")).toBeNull();
    expect(header()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("names an offline agent's matches with Connect instead of a bare header", async () => {
    const mockConnect = vi.fn((_agentId: string, _opts?: unknown) => Promise.resolve());
    useAppStore.setState({ connectRemoteAgent: mockConnect });
    const agent = makeAgent({ connectionState: "disconnected", isExpanded: false });
    seed(
      agent,
      [makeFolder({ id: "f-web", name: "web racks" })],
      [makeDef({ id: "d-web", name: "web prod" }), makeDef({ id: "d-db", name: "db" })]
    );

    render(agent, "web");
    const hint = q(`agent-offline-matches-${AGENT_ID}`);
    expect(hint?.textContent).toBe(
      "Matches on this agent: web racks, web prod. Connect to open them."
    );
    // Two names for the two matches the search counts.
    expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();

    await act(async () => {
      q(`agent-offline-matches-connect-${AGENT_ID}`)!.click();
      // Let the async connect chain settle.
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockConnect).toHaveBeenCalled();
    expect(mockConnect.mock.calls[0]?.[0]).toBe(AGENT_ID);
  });

  it("keeps the plain not-connected hint for an offline agent without a filter", () => {
    const agent = makeAgent({ connectionState: "disconnected", isExpanded: true });
    seed(agent, [], [makeDef({ id: "d-web", name: "web prod" })]);

    render(agent, "");
    expect(q(`agent-offline-matches-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-empty-${AGENT_ID}`)).not.toBeNull();
    expect(q(`agent-empty-${AGENT_ID}`)?.textContent).not.toContain("web prod");
  });
});
