import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { AgentNode } from "./AgentNode";
import { useAgentRowRequests, type AgentRowRequestKind } from "./AgentNode/agentRowRequest";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";

const cancelConnectAgent = vi.fn((_id: string) => Promise.resolve(true));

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
  cancelConnectAgent: (id: string) => cancelConnectAgent(id),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

const AGENT_ID = "agent-palette-request-test";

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
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

/** What the command palette asks the row (#8516). */
function request(kind: AgentRowRequestKind) {
  act(() => useAgentRowRequests.setState({ pending: { agentId: AGENT_ID, kind, at: Date.now() } }));
}

describe("AgentNode — requests from the command palette (#8516)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAgentRowRequests.setState({ pending: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function renderAgent(agent: RemoteAgentDefinition) {
    act(() => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent }),
        })
      );
    });
  }

  it("aborts a connect with the row's own Abort", () => {
    renderAgent(makeAgent({ connectionState: "connecting" }));
    request("cancel-connect");
    expect(cancelConnectAgent).toHaveBeenCalledWith(AGENT_ID);
    expect(useAgentRowRequests.getState().pending).toBeNull();
  });

  it("disconnects with the row's own Disconnect", () => {
    const disconnectRemoteAgent = vi.fn(() => Promise.resolve());
    useAppStore.setState({ disconnectRemoteAgent } as never);
    renderAgent(makeAgent({ connectionState: "connected" }));
    request("disconnect");
    expect(disconnectRemoteAgent).toHaveBeenCalledWith(AGENT_ID);
  });

  it("leaves another agent's request alone", () => {
    renderAgent(makeAgent({ connectionState: "connecting" }));
    act(() =>
      useAgentRowRequests.setState({
        pending: { agentId: "other", kind: "cancel-connect", at: Date.now() },
      })
    );
    expect(cancelConnectAgent).not.toHaveBeenCalled();
    expect(useAgentRowRequests.getState().pending).not.toBeNull();
  });
});
