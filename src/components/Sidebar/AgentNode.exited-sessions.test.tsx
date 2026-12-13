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
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";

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

const AGENT_ID = "agent-exited-group";
const DEF_ID = "def-persist";
const EXITED_ID = "agent-sess-exited";
const LIVE_ID = "agent-sess-live";
const LIVE_DESKTOP_ID = "desk-live";
let viewVersion = 2000;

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

function session(
  id: string,
  title: string,
  extra: Partial<AgentSessionInfo> = {}
): AgentSessionInfo {
  return { sessionId: id, title, type: "shell", status: "running", attached: false, ...extra };
}

/** Emit the session lifecycle: each tab id maps to its exit, or `null` while it runs. */
function lifecycle(sessions: Record<string, { code: number; reason: "dropped" | "clean" } | null>) {
  const view: Record<string, ProjectedSessionLifecycle> = {};
  for (const [tabId, exit] of Object.entries(sessions)) {
    view[tabId] = {
      status: "connected",
      reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
      ...(exit ? { exit } : {}),
    } as ProjectedSessionLifecycle;
  }
  act(() => __emitSessionViewForTest({ sessions: view }, ++viewVersion));
}

setupAgentsRegion();

/**
 * #7495: a persistent session whose process exited is not active. Its tab
 * shows "Process exited"; the sidebar must agree, from the same session
 * state: the row leaves "Active sessions" for the "Session ended" group and
 * says "Process exited".
 */
describe("AgentNode — exited sessions leave Active sessions (#7495)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let persistTab: string;

  const q = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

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
        [AGENT_ID]: [
          session(EXITED_ID, "persist", { definitionId: DEF_ID }),
          session(LIVE_ID, "pi · bash"),
        ],
      },
    });
    useAppStore
      .getState()
      .addTab(
        "pi · bash",
        "remote-session",
        { type: "remote-session", config: { agentId: AGENT_ID, sessionType: "shell" } },
        { contentType: "terminal", sessionId: LIVE_DESKTOP_ID }
      );
    // The process exited: the tab holds no session any more (Terminal's exit
    // handler unregisters it) and the lifecycle records the exit.
    persistTab = useAppStore.getState().addTab(
      "persist",
      "remote-session",
      { type: "remote-session", config: { agentId: AGENT_ID, sessionType: "shell" } },
      {
        contentType: "terminal",
        sessionId: null,
        persistentConnectionId: `${AGENT_ID}:${DEF_ID}`,
      }
    );
    mockAgentSessionIds.mockReset();
    mockAgentSessionIds.mockImplementation((sessionIds: string[]) => {
      const ids: Record<string, string> = {};
      if (sessionIds.includes(LIVE_DESKTOP_ID)) ids[LIVE_DESKTOP_ID] = LIVE_ID;
      return Promise.resolve(ids);
    });
  });

  afterEach(() => {
    lifecycle({});
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("lists the exited session under Session ended, marked Process exited", async () => {
    lifecycle({ [persistTab]: { code: 1, reason: "dropped" } });
    await render();

    const activeLabel = q(`agent-sessions-active-label-${AGENT_ID}`);
    const endedLabel = q(`agent-sessions-disconnected-label-${AGENT_ID}`);
    expect(endedLabel?.textContent).toContain("Session ended");
    const live = q(`agent-session-${LIVE_ID}`);
    const exited = q(`agent-session-${EXITED_ID}`);
    expect(before(activeLabel, live)).toBe(true);
    expect(before(live, endedLabel)).toBe(true);
    expect(before(endedLabel, exited)).toBe(true);
    expect(q(`agent-session-status-${EXITED_ID}`)?.textContent).toBe("Process exited");
    // A process exit is no dropped link: no Reconnect, no unplugged dot.
    expect(exited?.querySelector(".status-dot--disconnected")).toBeNull();
  });

  it("keeps a running persistent session under Active sessions", async () => {
    lifecycle({ [persistTab]: null });
    await render();

    expect(q(`agent-sessions-disconnected-label-${AGENT_ID}`)).toBeNull();
    expect(
      before(q(`agent-sessions-active-label-${AGENT_ID}`), q(`agent-session-${EXITED_ID}`))
    ).toBe(true);
    expect(q(`agent-session-status-${EXITED_ID}`)).toBeNull();
  });

  it("lists a session the agent reports exited under Session ended", async () => {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [] },
      agentFolders: { [AGENT_ID]: [] },
      agentSessions: {
        [AGENT_ID]: [session(LIVE_ID, "pi · bash"), session("gone", "old", { status: "exited" })],
      },
    });
    await render();

    expect(
      before(q(`agent-sessions-disconnected-label-${AGENT_ID}`), q("agent-session-gone"))
    ).toBe(true);
    expect(q("agent-session-status-gone")?.textContent).toBe("Process exited");
  });

  it("brings the exited tab forward from the row's Open item, offering no Reconnect", async () => {
    lifecycle({ [persistTab]: { code: 1, reason: "dropped" } });
    const setActiveTab = vi.fn();
    const adoptAndAttachAgentPersistentSession = vi.fn();
    useAppStore.setState({ setActiveTab, adoptAndAttachAgentPersistentSession });
    await render();

    await act(async () => {
      q(`agent-session-${EXITED_ID}`)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true })
      );
    });
    await flushAsync();
    expect(q(`context-agent-session-reconnect-${EXITED_ID}`)).toBeNull();
    await act(async () => {
      q(`context-agent-session-open-${EXITED_ID}`)!.dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
    });
    await flushAsync();

    expect(setActiveTab).toHaveBeenCalledWith(persistTab, expect.any(String));
    expect(adoptAndAttachAgentPersistentSession).not.toHaveBeenCalled();
  });
});
