/**
 * #7124: a row under an agent's "Active sessions" has a context menu with
 * "Open in a tab" and "Stop session…", so an ad-hoc or orphaned background
 * session can be ended from the place that lists it. Stop asks first with the
 * shared background-session confirm.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentSessionInfo } from "@/services/api";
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

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  agentSessionIds: vi.fn(() => Promise.resolve({})),
  closeAgentSession: (...a: unknown[]) => mockClose(...a),
  takeOverAgentSession: vi.fn(() => Promise.resolve()),
}));

const mockClose = vi.fn();

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-session-menu";

function makeAgent(): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Build Box",
    config: { host: "build-box", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
  };
}

const DEFINITION: AgentDefinitionInfo = {
  id: "def-bg",
  name: "Nightly",
  sessionType: "shell",
  config: {},
  persistent: true,
  folderId: null,
};

function session(id: string, title: string, definitionId?: string): AgentSessionInfo {
  return { sessionId: id, title, type: "shell", status: "running", attached: false, definitionId };
}

setupAgentsRegion();

describe("AgentNode — Active sessions row menu (#7124)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let stopPersistentSession: ReturnType<typeof vi.fn>;
  let adoptAndAttach: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    stopPersistentSession = vi.fn(() => Promise.resolve());
    adoptAndAttach = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      stopPersistentSession: stopPersistentSession as never,
      adoptAndAttachAgentPersistentSession: adoptAndAttach as never,
      persistentSessions: {
        [`${AGENT_ID}:def-bg`]: {
          connectionId: `${AGENT_ID}:def-bg`,
          sessionId: null,
          state: "running",
          attachedTabIds: [],
        },
      },
    });
    mockClose.mockReset();
    mockClose.mockResolvedValue(undefined);
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: [DEFINITION] },
      agentFolders: { [AGENT_ID]: [] },
      agentSessions: {
        [AGENT_ID]: [session("s-adhoc", "scratch shell"), session("s-bg", "Nightly", "def-bg")],
      },
    });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent: makeAgent() }),
        })
      );
    });
    await flushAsync();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const q = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  async function menu(sessionId: string, item: string) {
    await act(async () => {
      q(`agent-session-${sessionId}`)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true })
      );
    });
    await flushAsync();
    const el = q(`context-agent-session-${item}-${sessionId}`);
    expect(el).not.toBeNull();
    await act(async () => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();
  }

  async function click(testId: string) {
    await act(async () => q(testId)!.click());
    await flushAsync();
  }

  it("offers Open in a tab and Stop session…", async () => {
    await act(async () => {
      q("agent-session-s-adhoc")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flushAsync();
    expect(q("context-agent-session-open-s-adhoc")?.textContent).toContain("Open in a tab");
    expect(q("context-agent-session-stop-s-adhoc")?.textContent).toContain("Stop session…");
  });

  it("Open in a tab binds a tab to the session", async () => {
    await menu("s-adhoc", "open");
    expect(adoptAndAttach).toHaveBeenCalledWith(AGENT_ID, expect.anything(), "s-adhoc");
  });

  it("stops an ad-hoc session on the agent only after the confirm", async () => {
    await menu("s-adhoc", "stop");
    expect(q("confirm-stop-session-dialog")?.textContent).toContain('Stop "scratch shell"?');
    expect(mockClose).not.toHaveBeenCalled();
    await click("confirm-stop-session-confirm");
    expect(mockClose).toHaveBeenCalledWith(AGENT_ID, "s-adhoc");
  });

  it("cancel keeps the session running", async () => {
    await menu("s-adhoc", "stop");
    await click("confirm-stop-session-cancel");
    expect(mockClose).not.toHaveBeenCalled();
  });

  it("stops a tracked background session through its saved connection", async () => {
    await menu("s-bg", "stop");
    await click("confirm-stop-session-confirm");
    expect(stopPersistentSession).toHaveBeenCalledWith(`${AGENT_ID}:def-bg`);
    expect(mockClose).not.toHaveBeenCalled();
  });
});
