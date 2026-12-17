/**
 * The shared filter on an agent's tree (#6848): a matching agent folder shows
 * its whole subtree, and the agent's name, folder and connection rows
 * highlight the matched text the way saved rows do (#6840).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode, agentDefinitionHighlight } from "./AgentNode";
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
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

const AGENT_ID = "agent-filter-highlight-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Test Agent",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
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
    name: "Build Shell",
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

describe("agentDefinitionHighlight (#6848)", () => {
  it("marks the name first, else the description, case-insensitively", () => {
    const def = makeDef({ name: "Lab shell", description: "Bench console" });
    expect(agentDefinitionHighlight(def, "lab")).toEqual({
      name: { start: 0, end: 3 },
      description: null,
    });
    expect(agentDefinitionHighlight(def, "console")).toEqual({
      name: null,
      description: { start: 6, end: 13 },
    });
    expect(agentDefinitionHighlight(def, "")).toEqual({ name: null, description: null });
  });
});

describe("AgentNode — folder filter and match highlight (#6848)", () => {
  const highlights = new Map<string, { ranges: Range[] }>();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    highlights.clear();
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      }
    );
    vi.stubGlobal("CSS", { highlights });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const q = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  function highlighted(): string[] {
    return (highlights.get("tree-filter-match")?.ranges ?? []).map((r) => r.toString());
  }

  function renderWith(
    props: { filterQuery?: string; highlightQuery?: string },
    folders: AgentFolderInfo[],
    defs: AgentDefinitionInfo[],
    agent: RemoteAgentDefinition = makeAgent()
  ): void {
    seedAgentsRegion({
      remoteAgents: [agent],
      agentFolders: { [AGENT_ID]: folders },
      agentDefinitions: { [AGENT_ID]: defs },
    });
    act(() => {
      root.render(React.createElement(AgentNode, { agent, ...props }));
    });
  }

  it("a matching folder shows its whole subtree, nested folders included", () => {
    renderWith(
      { filterQuery: "racks" },
      [
        makeFolder({ id: "f-lab", name: "Lab racks" }),
        makeFolder({ id: "f-inner", name: "Inner", parentId: "f-lab" }),
        makeFolder({ id: "f-other", name: "Other" }),
      ],
      [
        makeDef({ id: "d-shell", name: "shell", folderId: "f-inner" }),
        makeDef({ id: "d-top", name: "top", folderId: "f-lab" }),
        makeDef({ id: "d-away", name: "away", folderId: "f-other" }),
      ]
    );

    expect(q("agent-folder-toggle-f-lab")).not.toBeNull();
    expect(q("agent-folder-toggle-f-inner")).not.toBeNull();
    expect(q("agent-definition-d-shell")).not.toBeNull();
    expect(q("agent-definition-d-top")).not.toBeNull();
    expect(q("agent-folder-toggle-f-other")).toBeNull();
    expect(q("agent-definition-d-away")).toBeNull();
    // Only the folder's matched text is painted.
    expect(highlighted()).toEqual(["racks"]);
  });

  it("paints a matching connection's name and marks a description match", () => {
    renderWith(
      { filterQuery: "bench" },
      [],
      [
        makeDef({ id: "d-name", name: "Bench shell" }),
        makeDef({ id: "d-desc", name: "Console", description: "Lab bench port" }),
      ]
    );

    expect(highlighted()).toEqual(["Bench"]);
    const description = q("agent-definition-description-d-desc")!;
    expect(description.textContent).toBe("Lab bench port");
    expect(description.querySelector("mark")?.textContent).toBe("bench");
  });

  it("highlights a name-matched agent and the matching rows in its full tree", () => {
    renderWith(
      { filterQuery: "", highlightQuery: "dev0" },
      [makeFolder({ id: "f-dev", name: "dev0 boxes" })],
      [makeDef({ id: "d-plain", name: "plain" })],
      makeAgent({ name: "Dev Agent (dev0)", description: "dev0 lab" })
    );

    // The full tree shows: no content filter.
    expect(q("agent-definition-d-plain")).not.toBeNull();
    expect(highlighted().sort()).toEqual(["dev0", "dev0"]);
    // The name matched, so the description is not marked as well.
    expect(q(`agent-description-${AGENT_ID}`)?.querySelector("mark")).toBeNull();
  });

  it("marks the agent's description when only it matches, and clears with the query", () => {
    const agent = makeAgent({ name: "Build box", description: "Lab bench" });
    renderWith({ filterQuery: "", highlightQuery: "bench" }, [], [], agent);
    const description = q(`agent-description-${AGENT_ID}`)!;
    expect(description.querySelector("mark")?.textContent).toBe("bench");
    expect(highlighted()).toEqual([]);

    renderWith({ filterQuery: "", highlightQuery: "" }, [], [], agent);
    expect(q(`agent-description-${AGENT_ID}`)?.querySelector("mark")).toBeNull();
    expect(highlights.has("tree-filter-match")).toBe(false);
  });
});
