/**
 * A host that still runs the root service an earlier setup installed keeps a
 * warning strip under its agent row (#7858), whatever the connection state,
 * until the backend clears the agent's `legacyServiceCommand`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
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
vi.mock("./AgentSetupDialog", () => ({
  AgentSetupDialog: ({ open, mode }: { open: boolean; mode: string }) =>
    open ? React.createElement("div", { "data-testid": `setup-dialog-${mode}` }) : null,
}));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

import { writeText } from "@tauri-apps/plugin-clipboard-manager";

const AGENT_ID = "agent-legacy-service-test";
const COMMAND =
  "systemctl disable --now termihub-agent; rm /etc/systemd/system/termihub-agent.service";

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

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();

describe("AgentNode — leftover root service strip (#7858)", () => {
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

  function render(agent: RemoteAgentDefinition): void {
    seedAgentsRegion({ remoteAgents: [agent], agentDefinitions: { [AGENT_ID]: [] } });
    act(() => {
      root.render(React.createElement(AgentNode, { agent, filterQuery: "" }));
    });
  }

  const strip = () => container.querySelector(`[data-testid="agent-legacy-service-${AGENT_ID}"]`);
  const button = (part: string) =>
    container.querySelector(
      `[data-testid="agent-legacy-service-${part}-${AGENT_ID}"]`
    ) as HTMLButtonElement | null;

  it.each(["connected", "disconnected"] as const)(
    "shows the strip on a %s agent whose host keeps the root service",
    (connectionState) => {
      render(makeAgent({ connectionState, legacyServiceCommand: COMMAND }));
      expect(strip()).not.toBeNull();
      expect(strip()?.getAttribute("aria-label")).toBe("Root service on Test Agent");
      expect(strip()?.textContent).toContain(
        "A root service from an earlier setup is still running"
      );
      expect(strip()?.textContent).toContain(COMMAND);
      expect(button("copy")?.textContent).toBe("Copy command");
      expect(button("setup")?.textContent).toBe("Set up agent…");
    }
  );

  it("shows no strip without a leftover service", () => {
    render(makeAgent());
    expect(strip()).toBeNull();
  });

  it("keeps the strip after Copy command", async () => {
    render(makeAgent({ legacyServiceCommand: COMMAND }));
    await act(async () => {
      button("copy")!.click();
    });
    expect(vi.mocked(writeText)).toHaveBeenCalledWith(COMMAND);
    expect(strip()).not.toBeNull();
  });

  it("opens the setup from the strip and keeps the strip while it is open", async () => {
    render(makeAgent({ legacyServiceCommand: COMMAND }));
    await act(async () => {
      button("setup")!.click();
    });
    expect(container.querySelector('[data-testid="setup-dialog-setup"]')).not.toBeNull();
    expect(strip()).not.toBeNull();
  });

  it("drops the strip once the backend clears the leftover service", () => {
    render(makeAgent({ legacyServiceCommand: COMMAND }));
    expect(strip()).not.toBeNull();
    render(makeAgent());
    expect(strip()).toBeNull();
  });
});
