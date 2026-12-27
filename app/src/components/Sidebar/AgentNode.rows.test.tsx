/**
 * Names, not settings (#5770): the Remote Agents tree shows each agent, saved
 * definition and live session by name, with markers only for what needs
 * attention. The agent's address and version are in the header tooltip; a
 * definition's session type is in its row tooltip; a running session is
 * routine and gets no marker.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode, agentHeaderTooltipLines, agentSessionStatusLabel } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { t } from "@/i18n/catalog";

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

vi.mock("@/hooks/useDesktopVersion", () => ({ useDesktopVersion: () => "1.4.0" }));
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
vi.mock("@/components/AgentUpdateBanner", () => ({
  useAgentUpdateStrip: () => ({ element: null, text: undefined, steps: [], onStep: () => {} }),
  useAgentUpdateMarker: () => null,
}));

// The header's action buttons wrap their icons in the Radix-backed Tooltip, which
// needs a TooltipProvider. Stub it to a passthrough so isolated renders don't
// require the app-root provider.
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

const AGENT_ID = "agent-rows-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Build box",
    config: { host: "build.example.com", port: 2222, username: "ci", authMethod: "agent" },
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
    agentDefinitions: {
      [AGENT_ID]: [
        {
          id: "def-1",
          name: "Build shell",
          sessionType: "shell",
          config: { shell: "bash" },
          persistent: false,
          folderId: null,
        },
      ],
    },
    agentFolders: { [AGENT_ID]: [] },
    agentSessions: {
      [AGENT_ID]: [
        {
          sessionId: "s-run",
          title: "Running one",
          type: "shell",
          status: "running",
          attached: false,
        },
        {
          sessionId: "s-exit",
          title: "Exited one",
          type: "shell",
          status: "exited",
          attached: false,
        },
      ],
    },
    remoteAgents: [agent],
  });
  act(() => {
    root.render(React.createElement(AgentNode, { agent }));
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

setupAgentsRegion();

describe("AgentNode — names, not settings (#5770)", () => {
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

  it("keeps the address off the agent header and in its tooltip", () => {
    renderAgent(makeAgent());
    const header = q(`agent-header-${AGENT_ID}`)!;
    expect(header.textContent).toContain("Build box");
    expect(header.textContent).not.toContain("build.example.com");
    // The shared tooltip, not a native title, names it (#6466); the details
    // stay reachable as the row's accessible description, its mark's words first.
    const row = q(`agent-row-${AGENT_ID}`)!;
    expect(row.hasAttribute("title")).toBe(false);
    expect(row.getAttribute("aria-description")).toBe("Connected\nci@build.example.com:2222");
  });

  it("names the agent in full in the shared row tooltip (#6466, #8251)", () => {
    renderAgent(makeAgent());
    const name = q(`agent-name-${AGENT_ID}`)!;
    const trigger = name.closest("[data-full-text-tooltip]");
    expect(trigger?.classList.contains("connection-tree__label-tip")).toBe(true);
    expect(container.querySelector("[title*='build.example.com']")).toBeNull();
  });

  it("says a due update with the row's one update dot, not a badge (#8251, #8256)", () => {
    type Caps = RemoteAgentDefinition["capabilities"];
    renderAgent(makeAgent({ capabilities: { agentVersion: "1.4.0" } as Caps }));
    expect(q(`agent-version-badge-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-state-${AGENT_ID}`)?.getAttribute("data-mark")).toBe("connected");
    expect(q(`agent-row-${AGENT_ID}`)?.getAttribute("aria-description")).toContain(
      "Agent version 1.4.0"
    );

    renderAgent(makeAgent({ capabilities: { agentVersion: "1.2.0" } as Caps }));
    expect(q(`agent-version-badge-${AGENT_ID}`)).toBeNull();
    const mark = q(`agent-state-${AGENT_ID}`);
    expect(mark?.getAttribute("data-mark")).toBe("update");
    expect(mark?.getAttribute("aria-label")).toBe("Update available");
    // The amber notice dot every update shows, never the warning triangle (#8256).
    expect(mark?.querySelector(".status-dot--notice")).not.toBeNull();
    expect(mark?.querySelector('[data-icon="warning"]')).toBeNull();
  });

  it("says the agent's description in its tooltip, never on a line of its own", () => {
    renderAgent(makeAgent({ description: "Lab bench" }));
    expect(q(`agent-description-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-row-${AGENT_ID}`)?.getAttribute("aria-description")).toBe(
      "Connected\nLab bench\nci@build.example.com:2222"
    );
  });

  it("shows a saved definition by name, without its session type", () => {
    renderAgent(makeAgent());
    const row = q("agent-definition-def-1")!;
    expect(row.textContent).toContain("Build shell");
    expect(row.textContent).not.toContain("shell)");
    expect(row.querySelector(".connection-tree__type")).toBeNull();
  });

  it("marks only an exited live session", () => {
    renderAgent(makeAgent());
    expect(q("agent-session-status-s-run")).toBeNull();
    // An exited session reads like its tab: "Process exited" (#7495).
    expect(q("agent-session-status-s-exit")?.textContent).toBe("Process exited");
  });
});

describe("agentHeaderTooltipLines / agentSessionStatusLabel", () => {
  it("says the mark's words, then the address and the version (#8199)", () => {
    expect(agentHeaderTooltipLines(makeAgent(), "Connected", "1.2.3")).toEqual([
      "Build box",
      "Connected",
      "ci@build.example.com:2222",
      "Agent version 1.2.3",
    ]);
  });

  it("leaves out what the agent does not have", () => {
    expect(agentHeaderTooltipLines(makeAgent(), null)).toEqual([
      "Build box",
      "ci@build.example.com:2222",
    ]);
  });

  it("says an unverified install once: in the tooltip when the mark does not (#8251)", () => {
    const unverified = makeAgent({ unverifiedInstall: true });
    const said = t("agent.unverified.description");
    expect(agentHeaderTooltipLines(unverified, "Offline")).toEqual([
      "Build box",
      "Offline",
      said,
      "ci@build.example.com:2222",
    ]);
    const mark = `Connected · ${said}`;
    expect(agentHeaderTooltipLines(unverified, mark)).toEqual([
      "Build box",
      mark,
      "ci@build.example.com:2222",
    ]);
  });

  it("capitalises the status word", () => {
    expect(agentSessionStatusLabel("exited")).toBe("Exited");
  });
});
