/**
 * Agent persistent-shell badge (#2086, refined by #2099).
 *
 * The ∞ badge appears ONLY on agent persistent shells, as the row's one
 * shared mark (TreeRowMark, #8148) with the run state as its tone. A persistent saved
 * definition on a connected agent keeps the ∞ — the session lives on the remote
 * agent and survives closing termiHub AND powering off / restarting this
 * machine. The badge's tooltip states exactly that. A non-persistent definition
 * shows no badge. Every other (non-agent) connection type shows no persistence
 * marker at all — see ConnectionList.persistent.test / Tab.persistent-badge.test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

const AGENT_ID = "agent-badge-test";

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
    persistent: true,
    folderId: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => {
    root.render(React.createElement(AgentNode, { agent: makeAgent() }));
  });
}

setupAgentsRegion();

describe("AgentNode — agent-backed persistence badge (#2086)", () => {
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

  it("renders the ∞ as the row's one mark, after the name, with a survives-restart name (#8148)", () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [makeDef({ persistent: true })] },
    });
    render();
    const badge = container.querySelector('[data-testid="persistent-badge-def-1"]');
    expect(badge).not.toBeNull();
    // The shared mark (TreeRowMark), an ∞ icon at mark size: no glyph of its own.
    expect(badge!.classList).toContain("tree-row-mark");
    expect(badge!.querySelector('[data-icon="infinity"]')).not.toBeNull();
    expect(badge!.textContent).not.toContain("∞");
    expect(badge!.getAttribute("aria-label") ?? "").toContain("restarting this machine");
    expect(badge!.getAttribute("aria-label") ?? "").toContain("Background session: Stopped");
    expect(badge!.getAttribute("data-run-state")).toBe("stopped");
    expect(badge!.classList).toContain("tree-row-mark--muted");
    // One mark, after the name, and no leading status dot.
    const row = container.querySelector('[data-testid="agent-definition-def-1"]')!;
    expect(row.querySelectorAll(".tree-row-mark")).toHaveLength(1);
    expect(row.querySelector(".status-dot")).toBeNull();
    expect(container.querySelector('[data-testid="persistent-state-dot-def-1"]')).toBeNull();
    const label = row.querySelector(".connection-tree__label")!;
    expect(label.compareDocumentPosition(badge!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Agent-backed rows must not use the desktop-local marker.
    expect(container.querySelector(".tab__local-persistent-badge")).toBeNull();
    expect(container.querySelector(".connection-tree__local-persistent-badge")).toBeNull();
  });

  it.each([
    // #8164: running reads in the shared running green, not a brighter grey.
    ["running", "tree-row-mark--success", '[data-icon="infinity"]', "Running"],
    ["attached", "tree-row-mark--success", '[data-icon="infinity"]', "Attached"],
    ["error", "tree-row-mark--error", "svg", "Error"],
    ["starting", "tree-row-mark--strong", ".ui-spinner, svg, [role]", "Starting"],
    ["stopping", "tree-row-mark--strong", ".ui-spinner, svg, [role]", "Stopping"],
  ] as const)(
    "a %s session shows its state in the one mark (#8148)",
    (state, toneClass, icon, word) => {
      seedAgentsRegion({
        remoteAgents: [makeAgent()],
        agentDefinitions: { [AGENT_ID]: [makeDef({ persistent: true })] },
      });
      useAppStore.setState({
        persistentSessions: {
          [`${AGENT_ID}:def-1`]: {
            connectionId: `${AGENT_ID}:def-1`,
            sessionId: "s1",
            state,
            attachedTabIds: [],
          },
        },
      } as Partial<ReturnType<typeof useAppStore.getState>>);
      render();
      const badge = container.querySelector('[data-testid="persistent-badge-def-1"]')!;
      expect(badge.classList).toContain(toneClass);
      expect(badge.getAttribute("data-run-state")).toBe(state);
      expect(badge.getAttribute("aria-label")).toContain(`Background session: ${word}`);
      expect(badge.querySelector(icon)).not.toBeNull();
    }
  );

  it("renders no ∞ badge for a non-persistent definition", () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [makeDef({ persistent: false })] },
    });
    render();
    expect(container.querySelector('[data-testid="persistent-badge-def-1"]')).toBeNull();
  });
});

// #8164: the mark's running tone is the colour a running service's dot shows,
// the shared success token, never a colour of its own.
describe("the running tone of the shared mark", () => {
  const rule = (css: string, selector: string) =>
    css.match(new RegExp(`${selector.replace(/[.-]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  it("paints with --color-success, as a running service's dot", () => {
    const rows = readFileSync(resolve(__dirname, "ConnectionList.css"), "utf8");
    const ui = readFileSync(resolve(__dirname, "../ui/ui.css"), "utf8");
    expect(rule(rows, ".tree-row-mark--success")).toMatch(/color:\s*var\(--color-success\);/);
    expect(rule(ui, ".status-dot--success")).toMatch(/var\(--color-success\);/);
  });
});
