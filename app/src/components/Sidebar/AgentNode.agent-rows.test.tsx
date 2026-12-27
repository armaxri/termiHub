/**
 * Agent rows (#5851): the agent's name gets the row width, empty states name
 * their action, and a host without the agent is a neutral next step.
 *
 *  - Connect / Reconnect are icon buttons beside the shared row's name, and
 *    the description is in its tooltip (#8251). jsdom does not lay out, so the
 *    narrow-width cases lock the structure.
 *  - A connected agent with nothing saved says "No connections yet."
 *    with a "New connection" link, not "Right-click to create one."
 *  - A connect that finds no agent leaves the row neutral ("Offline · Agent
 *    not installed") with Set up agent, not red + Reconnect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode, agentRowPresentation } from "./AgentNode";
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
const LONG_NAME = "sys-pr-agent-5d5f-with-a-long-name-the-user-gave";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: LONG_NAME,
    config: {
      host: "build-01.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      password: "secret",
    },
    connectionState: "disconnected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function renderAgent(agent: RemoteAgentDefinition, width = 240) {
  container.style.width = `${width}px`;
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

const q = <T extends HTMLElement = HTMLElement>(id: string) =>
  container.querySelector<T>(`[data-testid="${id}"]`);

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

setupAgentsRegion();

describe("AgentNode — agent rows (#5851)", () => {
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

  describe.each([160, 240, 320])("at a %ipx sidebar", (width) => {
    it.each([
      ["never connected", {}, "agent-connect"],
      ["failed", { lastError: "boom" }, "agent-reconnect"],
      ["connected", { connectionState: "connected" as const }, "agent-new-connection"],
    ])("%s: the actions are text-free icons beside the full name", (_l, over, actionId) => {
      renderAgent(makeAgent(over), width);
      const name = q(`agent-name-${AGENT_ID}`);
      expect(name?.textContent).toBe(LONG_NAME);
      const action = q(`${actionId}-${AGENT_ID}`);
      expect(action).not.toBeNull();
      // An icon button: no visible text competes with the name for the row.
      expect(action!.textContent).toBe("");
      expect(action!.getAttribute("aria-label")).toBeTruthy();
      // Beside the row button (#8251): the one action, then the "…".
      const header = q(`agent-header-${AGENT_ID}`)!;
      expect(action!.parentElement).toBe(header);
      const more = q(`agent-more-${AGENT_ID}`);
      expect(more?.parentElement).toBe(header);
      expect(header.querySelectorAll(":scope > button:not([data-agent-row])")).toHaveLength(2);
    });
  });

  it("shows no description line: the description is in the tooltip (#8251)", () => {
    renderAgent(makeAgent({ description: "Lab bench" }), 160);
    expect(q(`agent-description-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-row-${AGENT_ID}`)?.getAttribute("aria-description")).toContain("Lab bench");
  });

  describe("empty states name their action", () => {
    it("a connected agent with nothing saved offers New connection as a link", () => {
      const openEditor = vi.fn();
      useAppStore.setState({ openAgentDefinitionEditorTab: openEditor });
      renderAgent(makeAgent({ connectionState: "connected" }));
      const empty = q(`agent-empty-${AGENT_ID}`);
      expect(empty?.textContent).toBe("No connections yet. New connection");
      expect(empty?.textContent).not.toContain("Right-click");
      act(() => q(`agent-empty-new-connection-${AGENT_ID}`)!.click());
      expect(openEditor).toHaveBeenCalledWith(AGENT_ID, "new", null);
    });

    it("a reconnecting agent with nothing saved offers no New connection (#7127)", () => {
      renderAgent(makeAgent({ connectionState: "reconnecting" }));
      const empty = q(`agent-empty-${AGENT_ID}`);
      expect(empty?.textContent).toBe("No connections yet.");
      expect(q(`agent-empty-new-connection-${AGENT_ID}`)).toBeNull();
    });

    it("a disconnected agent offers one Connect: the row's action, no second link", async () => {
      // #5980: the expanded row showed the play icon and a "Connect" link under it.
      const connect = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({ connectRemoteAgent: connect });
      renderAgent(makeAgent());
      expect(q(`agent-empty-${AGENT_ID}`)?.textContent).toBe("Not connected.");
      expect(q(`agent-empty-connect-${AGENT_ID}`)).toBeNull();
      expect(q(`agent-empty-${AGENT_ID}`)?.querySelector("button")).toBeNull();
      await act(async () => q(`agent-connect-${AGENT_ID}`)!.click());
      await settle();
      expect(connect).toHaveBeenCalledWith(AGENT_ID, undefined);
    });
  });

  describe("not installed is a neutral next step", () => {
    it("maps not-installed to a neutral presentation with Set up agent", () => {
      expect(agentRowPresentation("disconnected", true, true)).toEqual({
        tone: "disabled",
        label: "Agent not installed",
        action: "setup",
      });
      // A live connection always wins.
      expect(agentRowPresentation("connected", false, true).action).toBeNull();
    });

    it("a connect that finds no agent leaves the row neutral with Set up agent", async () => {
      useAppStore.setState({
        connectRemoteAgent: vi.fn().mockRejectedValue({
          code: "agent_missing",
          message: "termihub-agent: not found",
          details: null,
        }),
      });
      renderAgent(makeAgent());
      await act(async () => q(`agent-connect-${AGENT_ID}`)!.click());
      await settle();

      const dot = q(`agent-state-${AGENT_ID}`);
      expect(dot?.className).toContain("tree-row-mark--word");
      expect(dot?.className).not.toContain("tree-row-mark--error");
      expect(dot?.getAttribute("aria-label")).toBe("Offline · Agent not installed");
      expect(q(`agent-reconnect-${AGENT_ID}`)).toBeNull();
      // One Set up action (#6721): the reason line's, no icon beside the name.
      expect(q(`agent-setup-${AGENT_ID}`)).toBeNull();
      expect(q(`agent-reason-step-setup-${AGENT_ID}`)?.textContent).toBe("Set up agent");
      // Said once (#7262): no second "not installed … yet" line under the reason.
      expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();
      expect(q(`agent-empty-setup-${AGENT_ID}`)).toBeNull();

      act(() => q(`agent-reason-step-setup-${AGENT_ID}`)!.click());
      expect(document.querySelector('[data-testid="setup-dialog-open"]')).not.toBeNull();
    });

    it("a stored not-installed error stays neutral after a remount", () => {
      renderAgent(makeAgent({ lastError: "[thub-code:agent_missing] not found" }));
      expect(q(`agent-state-${AGENT_ID}`)?.className).toContain("tree-row-mark--word");
      expect(q(`agent-reason-step-setup-${AGENT_ID}`)).not.toBeNull();
      expect(q(`agent-setup-${AGENT_ID}`)).toBeNull();
    });

    it("an expanded not-installed agent says it once, with one Set up agent (#7262)", () => {
      renderAgent(makeAgent({ lastError: "[thub-code:agent_missing] not found" }));
      const setups = Array.from(document.querySelectorAll("button")).filter(
        (b) => b.textContent === "Set up agent" || b.getAttribute("aria-label") === "Set up agent"
      );
      expect(setups.map((b) => b.getAttribute("data-testid"))).toEqual([
        `agent-reason-step-setup-${AGENT_ID}`,
      ]);
      const sentences = (document.body.textContent ?? "").match(/not installed on/g) ?? [];
      expect(sentences).toHaveLength(1);
      expect(q(`agent-reason-${AGENT_ID}`)?.textContent).toContain(
        "not installed on build-01.example.com"
      );
      expect(q(`agent-empty-${AGENT_ID}`)).toBeNull();
    });

    it("any other failure is still red + Reconnect", async () => {
      useAppStore.setState({
        connectRemoteAgent: vi.fn().mockRejectedValue(new Error("Connection refused")),
      });
      renderAgent(makeAgent());
      await act(async () => q(`agent-connect-${AGENT_ID}`)!.click());
      await settle();
      expect(q(`agent-state-${AGENT_ID}`)?.className).toContain("tree-row-mark--error");
      expect(q(`agent-reconnect-${AGENT_ID}`)).not.toBeNull();
      expect(q(`agent-setup-${AGENT_ID}`)).toBeNull();
    });
  });
});
