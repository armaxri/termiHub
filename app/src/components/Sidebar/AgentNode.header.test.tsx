/**
 * Agent-header presentation (#2524):
 *
 *  1. The connection state dot tracks the real `connectionState` — a
 *     disconnected / reconnecting / connecting agent never shows the green
 *     "connected" dot (regression guard for the stale-green bug).
 *  2. The agent name lives in the toggle with the state bubble + compact
 *     markers; the actions are icon buttons in a *sibling* container at the end
 *     of the same row, so they can never squeeze the name (#5851). A connected
 *     agent shows only "+" and one "…" menu, not four bare icons.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";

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
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  const { cloneElement } = await import("react");
  // The tooltip's text lands on its trigger as `data-tooltip`, so a test can read it.
  const Tooltip = ({
    content,
    children,
  }: {
    content: React.ReactNode;
    children: React.ReactElement;
  }) =>
    cloneElement(children as React.ReactElement<Record<string, unknown>>, {
      "data-tooltip": String(content),
    });
  return { ...actual, Tooltip };
});

// --- helpers -----------------------------------------------------------------

const AGENT_ID = "agent-header-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Production Box",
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

function stateDot(): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="agent-state-${AGENT_ID}"]`);
}

function header(): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="agent-header-${AGENT_ID}"]`);
}

setupAgentsRegion();

describe("AgentNode — header presentation (#2524)", () => {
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

  describe("state dot tracks connectionState (never stale green)", () => {
    // The dot renders via the shared StatusDot primitive, so state now maps to
    // the `--state-*` tones: connected → connected, (re)connecting → connecting,
    // a failed/dropped agent → disconnected, a never-connected one → the neutral
    // disabled tone (#5621).
    it("shows the connected tone when connected", () => {
      renderAgent(makeAgent({ connectionState: "connected" }));
      const cls = stateDot()?.className ?? "";
      expect(cls).toContain("tree-row-mark--success");
    });

    it("shows the disconnected tone — not connected — after a failure", () => {
      renderAgent(makeAgent({ connectionState: "disconnected", lastError: "boom" }));
      const cls = stateDot()?.className ?? "";
      expect(cls).toContain("tree-row-mark--error");
      expect(cls).not.toContain("tree-row-mark--success");
    });

    it("shows the connecting tone — not connected — while reconnecting", () => {
      renderAgent(makeAgent({ connectionState: "reconnecting" }));
      const cls = stateDot()?.className ?? "";
      expect(cls).toContain("tree-row-mark--strong");
      expect(cls).not.toContain("tree-row-mark--success");
    });

    it("shows the connecting tone — not connected — while connecting", () => {
      renderAgent(makeAgent({ connectionState: "connecting" }));
      const cls = stateDot()?.className ?? "";
      expect(cls).toContain("tree-row-mark--strong");
      expect(cls).not.toContain("tree-row-mark--success");
    });

    it.each([
      ["connected", "Connected"],
      ["connecting", "Connecting"],
      ["reconnecting", "Reconnecting"],
      ["disconnected", "Connection failed"],
    ] as const)(
      "exposes a non-colour accessible name (%s → %s) for the state dot",
      (connectionState, label) => {
        renderAgent(makeAgent({ connectionState, lastError: "boom" }));
        const dot = stateDot();
        // role=img + aria-label surface the state to AT without hover/colour.
        expect(dot?.getAttribute("role")).toBe("img");
        expect(dot?.getAttribute("aria-label")).toBe(label);
      }
    );
  });

  describe("the shared one-line row (#8251)", () => {
    function row(): HTMLElement | null {
      return container.querySelector<HTMLElement>(`[data-testid="agent-row-${AGENT_ID}"]`);
    }

    it("renders the header through the shared list row, with no dividers of its own", () => {
      renderAgent(makeAgent());
      expect(header()?.className).toContain("tree-list-row");
      expect(header()?.className).toContain("agent-header");
      expect(container.querySelector(".connection-list__group-header")).toBeNull();
      // A tree item of the Remote agents tree (#8593).
      expect(row()?.getAttribute("role")).toBe("treeitem");
      expect(row()?.getAttribute("aria-level")).toBe("1");
    });

    it("leads with the chevron and says whether the agent is open", () => {
      renderAgent(makeAgent({ isExpanded: true }));
      expect(row()?.getAttribute("aria-expanded")).toBe("true");
      expect(row()?.querySelector(".connection-tree__chevron")).not.toBeNull();
      renderAgent(makeAgent({ isExpanded: false }));
      expect(row()?.getAttribute("aria-expanded")).toBe("false");
    });

    it("shows the name on one line, then the one mark, inside the row button", () => {
      renderAgent(makeAgent({ description: "Lab bench" }));
      const name = container.querySelector(`[data-testid="agent-name-${AGENT_ID}"]`);
      expect(name?.textContent).toBe("Production Box");
      expect(name?.className).toContain("connection-tree__label");
      expect(row()!.contains(name)).toBe(true);
      expect(row()!.contains(stateDot())).toBe(true);
      expect(row()!.querySelectorAll(".tree-row-mark")).toHaveLength(1);
      // The description is in the tooltip, not a second line.
      expect(container.querySelector(`[data-testid="agent-description-${AGENT_ID}"]`)).toBeNull();
      expect(row()?.getAttribute("aria-description")).toContain("Lab bench");
    });

    it("names the state in the row's accessible name", () => {
      renderAgent(makeAgent({ connectionState: "disconnected", lastError: "boom" }));
      expect(row()?.getAttribute("aria-label")).toBe("Production Box, Connection failed");
    });
  });

  // The state's one action and the "…" are the row's hover actions (#8251),
  // beside the row button, never inside it.
  describe("the state action is the row's hover action", () => {
    function actionsOf(): string[] {
      return [...header()!.querySelectorAll(":scope > button:not([data-agent-row])")].map(
        (b) => b.getAttribute("aria-label") ?? ""
      );
    }

    it.each([
      ["never connected → Connect", { connectionState: "disconnected" as const }, "Connect"],
      [
        "failed → Reconnect",
        { connectionState: "disconnected" as const, lastError: "boom" },
        "Reconnect",
      ],
      ["connecting → Abort", { connectionState: "connecting" as const }, "Abort"],
      ["connected → New connection", { connectionState: "connected" as const }, "New connection"],
    ])("%s, then the \u2026", (_label, overrides, action) => {
      renderAgent(makeAgent(overrides));
      expect(actionsOf()).toEqual([action, "More actions for Production Box"]);
      for (const button of header()!.querySelectorAll(":scope > button:not([data-agent-row])")) {
        expect(button.className).toContain("ui-row-actions");
        expect(button.getAttribute("tabindex")).toBe("-1");
      }
    });

    it("keeps the connected agent's other actions in the menu, not on the row", () => {
      renderAgent(makeAgent({ connectionState: "connected" }));
      expect(container.querySelector(`[data-testid="agent-disconnect-${AGENT_ID}"]`)).toBeNull();
    });

    it("shows Connect and Reconnect as icon buttons, so the name keeps the width", () => {
      renderAgent(makeAgent({ connectionState: "disconnected" }));
      const connect = container.querySelector(`[data-testid="agent-connect-${AGENT_ID}"]`);
      expect(connect?.textContent).toBe("");
      expect(connect?.getAttribute("aria-label")).toBe("Connect");
      renderAgent(makeAgent({ connectionState: "disconnected", lastError: "boom" }));
      const reconnect = container.querySelector(`[data-testid="agent-reconnect-${AGENT_ID}"]`);
      expect(reconnect?.textContent).toBe("");
      expect(reconnect?.getAttribute("data-tooltip")).toBe("Reconnect — boom");
    });
  });
});
