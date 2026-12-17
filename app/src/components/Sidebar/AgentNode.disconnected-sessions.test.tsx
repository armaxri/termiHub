/**
 * #7484: a session whose tab is disconnected (an agent Disconnect ended the
 * tab while the agent runs the session on) is not listed under "Active
 * sessions". It moves to a group under the shared "Session ended" word
 * (connectionStateCopy), with a status dot and that word on the row, and
 * Reconnect works from its row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentSessionInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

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

const mockAgentSessionIds = vi.fn();

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  agentSessionIds: (...a: unknown[]) => mockAgentSessionIds(...a),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  sessionGetCapabilities: vi.fn(() => Promise.resolve({ monitoring: false, fileBrowser: false })),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
  fireAndForget: vi.fn(),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-disconnected-group";
const LIVE_ID = "agent-sess-live";
const DEAD_ID = "agent-sess-dead";
const LIVE_DESKTOP_ID = "desk-live";

function makeAgent(): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Pi",
    config: { host: "pi", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
  };
}

function session(id: string, title: string): AgentSessionInfo {
  return { sessionId: id, title, type: "shell", status: "running", attached: false };
}

function openAgentTab(sessionId: string | null, title: string): string {
  return useAppStore
    .getState()
    .addTab(
      title,
      "remote-session",
      { type: "remote-session", config: { agentId: AGENT_ID, sessionType: "shell" } },
      { contentType: "terminal", sessionId }
    );
}

setupAgentsRegion();

describe("AgentNode — disconnected sessions leave Active sessions (#7484)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deadTab: string;

  const q = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  /** Whether `a` comes before `b` in document order. */
  const before = (a: Element | null, b: Element | null) =>
    !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  async function render() {
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent: makeAgent() }),
        })
      );
    });
    await flushAsync();
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [] },
      agentFolders: { [AGENT_ID]: [] },
      agentSessions: {
        [AGENT_ID]: [session(DEAD_ID, "pi · bash"), session(LIVE_ID, "persist")],
      },
    });
    openAgentTab(LIVE_DESKTOP_ID, "persist");
    deadTab = openAgentTab(null, "pi · bash");
    mockAgentSessionIds.mockReset();
    mockAgentSessionIds.mockImplementation((sessionIds: string[], tabIds: string[]) => {
      const ids: Record<string, string> = {};
      if (sessionIds.includes(LIVE_DESKTOP_ID)) ids[LIVE_DESKTOP_ID] = LIVE_ID;
      if (sessionIds.includes("desk-back")) ids["desk-back"] = DEAD_ID;
      if (tabIds.includes(deadTab)) ids[deadTab] = DEAD_ID;
      return Promise.resolve(ids);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("lists the disconnected session under its own Session ended group", async () => {
    await render();

    const activeLabel = q(`agent-sessions-active-label-${AGENT_ID}`);
    const disconnectedLabel = q(`agent-sessions-disconnected-label-${AGENT_ID}`);
    expect(activeLabel?.textContent).toContain("Active sessions");
    expect(disconnectedLabel?.textContent).toContain("Session ended");

    const live = q(`agent-session-${LIVE_ID}`);
    const dead = q(`agent-session-${DEAD_ID}`);
    // The live row sits under Active sessions, the dead one below Session ended.
    expect(before(activeLabel, live)).toBe(true);
    expect(before(live, disconnectedLabel)).toBe(true);
    expect(before(disconnectedLabel, dead)).toBe(true);
  });

  // #8057: the mark is the tab's disconnected mark, as on the tab.
  it("marks the disconnected row with the tab's mark and the word Session ended", async () => {
    await render();

    const dead = q(`agent-session-${DEAD_ID}`);
    expect(dead?.querySelector(".tab__state-dot--disconnected")).not.toBeNull();
    expect(q(`agent-session-status-${DEAD_ID}`)?.textContent).toBe("Session ended");
    // The live row carries neither.
    const live = q(`agent-session-${LIVE_ID}`);
    expect(live?.querySelector(".tab__state-dot--disconnected")).toBeNull();
    expect(q(`agent-session-status-${LIVE_ID}`)).toBeNull();
  });

  it("shows no Active sessions heading when every session is disconnected", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [] },
      agentFolders: { [AGENT_ID]: [] },
      agentSessions: { [AGENT_ID]: [session(DEAD_ID, "pi · bash")] },
    });
    await render();

    expect(q(`agent-sessions-active-label-${AGENT_ID}`)).toBeNull();
    expect(q(`agent-sessions-disconnected-label-${AGENT_ID}`)).not.toBeNull();
  });

  it("reconnects the tab from the disconnected row's menu", async () => {
    const reconnectTerminal = vi.fn();
    const setActiveTab = vi.fn();
    useAppStore.setState({ reconnectTerminal, setActiveTab });
    await render();

    await act(async () => {
      q(`agent-session-${DEAD_ID}`)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true })
      );
    });
    await flushAsync();
    const item = q(`context-agent-session-reconnect-${DEAD_ID}`);
    expect(item?.textContent).toContain("Reconnect");
    await act(async () => {
      item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();

    expect(reconnectTerminal).toHaveBeenCalledWith(deadTab);
    expect(setActiveTab).toHaveBeenCalledWith(deadTab, expect.any(String));
  });

  it("offers no Reconnect on a live row", async () => {
    await render();
    await act(async () => {
      q(`agent-session-${LIVE_ID}`)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true })
      );
    });
    await flushAsync();
    expect(q(`context-agent-session-open-${LIVE_ID}`)).not.toBeNull();
    expect(q(`context-agent-session-reconnect-${LIVE_ID}`)).toBeNull();
  });

  it("moves the row back to Active sessions once its tab reconnects", async () => {
    await render();
    expect(
      before(q(`agent-sessions-disconnected-label-${AGENT_ID}`), q(`agent-session-${DEAD_ID}`))
    ).toBe(true);

    await act(async () => {
      useAppStore.getState().setTabSessionId(deadTab, "desk-back");
    });
    await flushAsync();

    expect(q(`agent-sessions-disconnected-label-${AGENT_ID}`)).toBeNull();
    expect(
      before(q(`agent-sessions-active-label-${AGENT_ID}`), q(`agent-session-${DEAD_ID}`))
    ).toBe(true);
    expect(q(`agent-session-status-${DEAD_ID}`)).toBeNull();
  });

  it("keeps keyboard order in step with the groups", async () => {
    await render();
    // Roving tab order follows the rendered order: the live row first.
    const rows = [...document.querySelectorAll('[data-testid^="agent-session-agent-sess-"]')];
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      `agent-session-${LIVE_ID}`,
      `agent-session-${DEAD_ID}`,
    ]);
    expect(q(`agent-session-${LIVE_ID}`)?.getAttribute("tabindex")).toBe("0");
  });
});
