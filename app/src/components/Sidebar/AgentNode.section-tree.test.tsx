/**
 * The Remote agents section is one roving tree (#8593), as the saved
 * connections are: one Tab stop, agent headers are tree items with
 * `aria-expanded`, Up/Down move across the headers and the rows of an
 * expanded agent (and up into the saved tree), Right expands or enters,
 * Left collapses or goes to the parent, and an agent's failure steps are
 * reached by Tab only while its own row is the stop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentNode } from "./AgentNode";
import {
  AgentSectionRovingContext,
  createAgentSectionRoving,
  type AgentSectionRoving,
} from "./AgentNode/agentSectionRoving";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useAppStore } from "@/store/appStore";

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
vi.mock("@dnd-kit/utilities", () => ({ CSS: { Transform: { toString: () => "" } } }));
vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, Tooltip: ({ children }: { children: React.ReactNode }) => children };
});

function makeAgent(
  id: string,
  overrides: Partial<RemoteAgentDefinition> = {}
): RemoteAgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    config: { host: `${id}.example`, port: 22, username: "ops", authMethod: "password" },
    connectionState: "disconnected",
    isExpanded: false,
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

function def(id: string, name: string): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent: false, folderId: null };
}

// A connected, expanded agent with two saved connections, an offline one and
// a failed one, as the visual harness shows them.
const AGENTS = [
  makeAgent("lab", { connectionState: "connected", isExpanded: true }),
  makeAgent("edge"),
  makeAgent("down", { lastError: "[thub-code:unreachable] connect timed out" }),
];

let container: HTMLDivElement;
let root: Root;
let roving: AgentSectionRoving;
const toggleRemoteAgent = vi.fn();

function render(agents: RemoteAgentDefinition[] = AGENTS) {
  seedAgentsRegion({
    remoteAgents: agents,
    agentDefinitions: { lab: [def("d1", "alpha"), def("d2", "bravo")], edge: [], down: [] },
    agentFolders: { lab: [], edge: [], down: [] },
    agentSessions: { lab: [], edge: [], down: [] },
  });
  useAppStore.setState({ toggleRemoteAgent });
  act(() => {
    roving.setAgents(agents.map((a) => a.id));
    root.render(
      React.createElement(
        "div",
        { className: "connection-list" },
        // The saved tree above the section, its last row reached by Up.
        React.createElement(
          "div",
          { role: "tree", "data-connection-tree": "saved" },
          React.createElement("button", { role: "treeitem", "data-testid": "saved-last" })
        ),
        React.createElement(
          "div",
          { role: "tree", "data-agent-list": "" },
          React.createElement(
            AgentSectionRovingContext.Provider,
            { value: roving },
            agents.map((agent) => React.createElement(AgentNode, { key: agent.id, agent }))
          )
        ),
        React.createElement("button", { "data-testid": "after" })
      )
    );
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const header = (id: string) => q(`agent-row-${id}`);
const defRow = (id: string) => q(`agent-definition-${id}`);
const treeRows = () =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-agent-tree="lab"] [role="treeitem"]'));

/** Every element Tab stops at inside the section, in order. */
function sectionTabStops(): HTMLElement[] {
  const section = container.querySelector("[data-agent-list]")!;
  return Array.from(section.querySelectorAll<HTMLElement>("button, [tabindex]")).filter(
    (el) => el.tabIndex >= 0 && el.getAttribute("tabindex") !== "-1"
  );
}

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function focus(el: HTMLElement) {
  act(() => el.focus());
}

setupAgentsRegion();

describe("AgentNode — the Remote agents section is one roving tree (#8593)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    roving = createAgentSectionRoving();
    useAgentSetupStatus.setState({ phases: {}, tabs: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders agent headers as level-1 tree items with aria-expanded", () => {
    render();
    expect(header("lab").getAttribute("role")).toBe("treeitem");
    expect(header("lab").getAttribute("aria-level")).toBe("1");
    expect(header("lab").getAttribute("aria-expanded")).toBe("true");
    expect(header("edge").getAttribute("aria-expanded")).toBe("false");
    expect(treeRows()[0].getAttribute("aria-level")).toBe("2");
  });

  it("is one Tab stop: the first agent's header, no failure step", () => {
    render();
    expect(sectionTabStops()).toEqual([header("lab")]);
  });

  it("moves the Tab stop with focus, and a failed agent's steps follow its row", () => {
    render();
    focus(header("down"));
    const stops = sectionTabStops();
    expect(stops[0]).toBe(header("down"));
    // Its failure steps come after its focused row, and nothing else.
    expect(stops.length).toBeGreaterThan(1);
    expect(stops.slice(1).every((el) => el.closest('[data-testid="agent-reason-down"]'))).toBe(
      true
    );
    focus(header("edge"));
    expect(sectionTabStops()).toEqual([header("edge")]);
  });

  it("Down moves through the headers and an expanded agent's rows, Up goes back", () => {
    render();
    const [alpha, bravo] = treeRows();
    focus(header("lab"));
    press(header("lab"), "ArrowDown");
    expect(document.activeElement).toBe(alpha);
    press(alpha, "ArrowDown");
    expect(document.activeElement).toBe(bravo);
    press(bravo, "ArrowDown");
    expect(document.activeElement).toBe(header("edge"));
    press(header("edge"), "ArrowDown");
    expect(document.activeElement).toBe(header("down"));
    press(header("down"), "ArrowUp");
    expect(document.activeElement).toBe(header("edge"));
    press(header("edge"), "ArrowUp");
    expect(document.activeElement).toBe(bravo);
    press(alpha, "ArrowUp");
    expect(document.activeElement).toBe(header("lab"));
  });

  it("keeps one Tab stop while focus is inside an agent's rows", () => {
    render();
    const [alpha, bravo] = treeRows();
    focus(bravo);
    expect(sectionTabStops()).toEqual([bravo]);
    expect(alpha.getAttribute("tabindex")).toBe("-1");
    expect(header("lab").getAttribute("tabindex")).toBe("-1");
  });

  it("Up from the first header goes to the saved tree's last row", () => {
    render();
    focus(header("lab"));
    press(header("lab"), "ArrowUp");
    expect(document.activeElement).toBe(q("saved-last"));
  });

  it("Right expands a closed agent, or enters an open one", () => {
    render();
    focus(header("edge"));
    press(header("edge"), "ArrowRight");
    expect(toggleRemoteAgent).toHaveBeenCalledWith("edge");
    focus(header("lab"));
    press(header("lab"), "ArrowRight");
    expect(document.activeElement).toBe(treeRows()[0]);
  });

  it("Left collapses an open agent, and goes from a row to its agent", () => {
    render();
    const [, bravo] = treeRows();
    focus(bravo);
    press(bravo, "ArrowLeft");
    expect(document.activeElement).toBe(header("lab"));
    press(header("lab"), "ArrowLeft");
    expect(toggleRemoteAgent).toHaveBeenCalledWith("lab");
    toggleRemoteAgent.mockClear();
    focus(header("edge"));
    press(header("edge"), "ArrowLeft");
    expect(toggleRemoteAgent).not.toHaveBeenCalled();
  });

  it("Home and End go to the section's first and last rows", () => {
    render();
    focus(header("edge"));
    press(header("edge"), "End");
    expect(document.activeElement).toBe(header("down"));
    press(header("down"), "Home");
    expect(document.activeElement).toBe(header("lab"));
  });

  it("hands the Tab stop back to the header when its rows go away", () => {
    render();
    focus(treeRows()[1]);
    render([{ ...AGENTS[0], isExpanded: false }, AGENTS[1], AGENTS[2]]);
    expect(sectionTabStops()[0]).toBe(header("lab"));
    expect(defRow("d1")).toBeNull();
  });
});
