/**
 * A just-connected agent's saved connections are still loading (#7453): the row
 * says so quietly and does not claim "No connections yet" with a New connection
 * link until a load has actually come back empty.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import {
  markAgentListFailed,
  markAgentListLoaded,
  markAgentListLoading,
  resetAgentListLoadsForTest,
} from "@/store/agentListLoad";
// --- mocks required by AgentNode --------------------------------------------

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
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: vi.fn(() =>
    Promise.resolve({ usedStoredCredential: false, password: null })
  ),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("./AgentSetupDialog", () => ({
  AgentSetupDialog: ({ open }: { open: boolean }) =>
    open ? React.createElement("div", { "data-testid": "setup-dialog-open" }) : null,
}));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("@/components/AgentUpdateBanner", () => ({
  useAgentUpdateStrip: () => ({ element: null, text: undefined, steps: [], onStep: () => {} }),
  useAgentUpdateMarker: () => null,
}));
// The row menu's "…" button imports its Tooltip directly (#7966).
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, Tooltip: ({ children }: { children: React.ReactNode }) => children };
});

// --- helpers -----------------------------------------------------------------

const AGENT_ID = "agent-list-loading-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Pi",
    config: {
      host: "pi.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      password: "secret",
    },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function renderAgent(agent: RemoteAgentDefinition) {
  seedAgentsRegion({
    agentDefinitions: { [AGENT_ID]: [] },
    agentFolders: { [AGENT_ID]: [] },
    agentSessions: { [AGENT_ID]: [] },
    remoteAgents: [agent],
  });
  act(() => {
    root.render(React.createElement(AgentNode, { agent }));
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

setupAgentsRegion();

describe("AgentNode — connections still loading (#7453)", () => {
  beforeEach(() => {
    resetAgentListLoadsForTest();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetAgentListLoadsForTest();
  });

  it("shows a quiet loading line, not the empty state, while the list loads", () => {
    markAgentListLoading(AGENT_ID);
    renderAgent(makeAgent());

    const loading = q(`agent-loading-${AGENT_ID}`);
    expect(loading?.textContent).toBe("Loading connections…");
    // In the Remote agents tree the line is hidden and its row says it (#9354).
    expect(loading?.getAttribute("aria-hidden")).toBe("true");
    expect(q(`agent-row-${AGENT_ID}`)?.getAttribute("aria-description")).toContain(
      "Loading connections…"
    );
    expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-empty-new-connection-${AGENT_ID}`)).toBeNull();
  });

  it("shows No connections yet once a load comes back empty", () => {
    markAgentListLoading(AGENT_ID);
    renderAgent(makeAgent());
    act(() => markAgentListLoaded(AGENT_ID, 0));

    expect(q(`agent-loading-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-empty-${AGENT_ID}`)?.textContent).toBe("No connections yet. New connection");
    expect(q(`agent-row-${AGENT_ID}`)?.getAttribute("aria-description")).toContain(
      "No connections yet."
    );
  });

  it("shows the loaded connections, and no empty state, once they arrive", () => {
    markAgentListLoading(AGENT_ID);
    renderAgent(makeAgent());
    act(() => {
      markAgentListLoaded(AGENT_ID, 1);
      seedAgentsRegion({
        agentDefinitions: {
          [AGENT_ID]: [
            {
              id: "persisting-shell",
              name: "Persisting Shell",
              sessionType: "shell",
              config: {},
              persistent: false,
              folderId: null,
            },
          ],
        },
      });
    });

    expect(q(`agent-loading-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();
    expect(container.textContent).toContain("Persisting Shell");
  });

  it("says the load failed, with Retry, rather than No connections yet", () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ refreshAgentSessions: refresh });
    markAgentListLoading(AGENT_ID);
    renderAgent(makeAgent());
    act(() => markAgentListFailed(AGENT_ID));

    expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();
    const failed = q(`agent-load-failed-${AGENT_ID}`);
    expect(failed?.textContent).toBe("Couldn't load connections.Retry");
    // The one failed-row line, red, with Retry as its step (#8524).
    expect(failed?.className).toContain("agent-node__reason");
    expect(failed?.getAttribute("data-state")).toBe("error");
    act(() => q(`agent-load-retry-${AGENT_ID}`)!.click());
    expect(refresh).toHaveBeenCalledWith(AGENT_ID);
  });

  it("keeps the empty state for an agent whose load was never tracked", () => {
    renderAgent(makeAgent());
    expect(q(`agent-loading-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-empty-${AGENT_ID}`)?.textContent).toBe("No connections yet. New connection");
  });
});
