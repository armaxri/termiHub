/**
 * The agent connection just saved from the editor shows the one shared
 * just-saved mark (#8029, #7954) on its tree row, and only for a moment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { JustSavedRowsContext } from "@/hooks/useJustSavedRow";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { agentDefinitionRowKey, markRowSaved } from "@/store/savedRows";
import { useJustSavedTreeRows } from "./useJustSavedTreeRows";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/services/api";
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

const AGENT_ID = "agent-just-saved-test";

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

/** The agent's tree as Connections shows it: the list provides the saved rows. */
function Tree({ agent }: { agent: RemoteAgentDefinition }) {
  const { agentDefinitions } = useProjectedAgents();
  const justSaved = useJustSavedTreeRows([], agentDefinitions);
  return React.createElement(
    JustSavedRowsContext.Provider,
    { value: justSaved },
    React.createElement(AgentNode, { agent })
  );
}

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();

describe("AgentNode — the just-saved row (#8029)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  const rowOf = (id: string) =>
    container
      .querySelector(`[data-testid="agent-definition-${id}"]`)!
      .closest<HTMLElement>(".connection-tree__item-row")!;
  const marked = (id: string) => rowOf(id).classList.contains("ui-row--just-saved");

  it("marks the agent connection the editor saved with the shared mark, then unmarks it", () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: {
        [AGENT_ID]: [makeDef({ id: "def-1" }), makeDef({ id: "def-2", name: "Other" })],
      },
    });
    act(() => root.render(React.createElement(Tree, { agent: makeAgent() })));
    expect(marked("def-1")).toBe(false);

    act(() => markRowSaved("agentConnections", agentDefinitionRowKey(AGENT_ID, "def-1")));
    expect(marked("def-1")).toBe(true);
    expect(rowOf("def-1").getAttribute("data-just-saved")).toBe("true");
    expect(rowOf("def-1").classList.contains("ui-row--selected")).toBe(false);
    expect(marked("def-2")).toBe(false);

    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("def-1")).toBe(false);
  });

  it("does not mark another agent's connection with the same id", () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: {
        [AGENT_ID]: [makeDef({ id: "def-1" })],
        other: [makeDef({ id: "def-1" })],
      },
    });
    act(() => root.render(React.createElement(Tree, { agent: makeAgent() })));
    act(() => markRowSaved("agentConnections", agentDefinitionRowKey("other", "def-1")));
    expect(marked("def-1")).toBe(false);
  });
});
