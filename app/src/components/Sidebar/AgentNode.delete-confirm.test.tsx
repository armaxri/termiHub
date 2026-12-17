/**
 * Agent-side deletes confirm first (#5158): a remote agent (whose delete also
 * disconnects it, which the confirm says), an agent's saved connection, and an
 * agent folder. The saved connection and the folder go through the one delete
 * flow (#7909): they offer Undo and so "Don't ask again"; the agent does not.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo, AgentHostSessionInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";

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
  listAgentHostSessions: (...a: unknown[]) => mockListHost(...a),
  closeAgentSession: (...a: unknown[]) => mockClose(...a),
  takeOverAgentSession: vi.fn(() => Promise.resolve()),
}));

const mockListHost = vi.fn();
const mockClose = vi.fn();

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
  fireAndForget: vi.fn(),
}));
const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: (...a: unknown[]) => toastInfo(...a) } };
});
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

const AGENT_ID = "agent-del";

function makeAgent(
  connectionState: RemoteAgentDefinition["connectionState"]
): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Prod Agent",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState,
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes: [],
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
  };
}

const DEFINITIONS: AgentDefinitionInfo[] = [
  {
    id: "d1",
    name: "Build Box",
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
  },
  { id: "d2", name: "Inner", sessionType: "shell", config: {}, persistent: false, folderId: "f1" },
];
const FOLDERS: AgentFolderInfo[] = [
  { id: "f1", name: "Servers", parentId: null, isExpanded: true },
];

setupAgentsRegion();

describe("AgentNode — delete confirmations (#5158)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deleteRemoteAgent: Mock<(agentId: string) => void>;
  let shutdownRemoteAgent: Mock<(agentId: string) => Promise<number>>;
  let deleteAgentDef: Mock<(agentId: string, defId: string) => Promise<void>>;
  let deleteAgentFolder: Mock<(agentId: string, folderId: string) => Promise<void>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    deleteRemoteAgent = vi.fn();
    deleteAgentDef = vi.fn(() => Promise.resolve());
    deleteAgentFolder = vi.fn(() => Promise.resolve());
    shutdownRemoteAgent = vi.fn(() => Promise.resolve(0));
    useAppStore.setState({
      deleteRemoteAgent,
      deleteAgentDef,
      deleteAgentFolder,
      shutdownRemoteAgent,
    });
    mockListHost.mockReset();
    mockClose.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(state: RemoteAgentDefinition["connectionState"] = "connected") {
    const agent = makeAgent(state);
    seedAgentsRegion({
      remoteAgents: [agent],
      agentDefinitions: { [AGENT_ID]: DEFINITIONS },
      agentFolders: { [AGENT_ID]: FOLDERS },
      agentSessions: {},
    });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent }),
        })
      );
    });
    await flushAsync();
  }

  const q = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  async function openMenuAndSelect(row: HTMLElement, item: string) {
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flushAsync();
    const el = q(item);
    expect(el).not.toBeNull();
    await act(async () => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();
  }

  const header = () => q(`agent-header-${AGENT_ID}`) as HTMLElement;
  const defRow = () => q("agent-definition-d1") as HTMLElement;
  const folderRow = () =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Servers")
    ) as HTMLElement;

  async function click(testId: string) {
    await act(async () => q(testId)!.click());
    await flushAsync();
  }

  describe("remote agent", () => {
    it("confirms, says a connected agent is disconnected, and has no opt-out", async () => {
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      const dialog = q("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Prod Agent");
      expect(dialog?.textContent).toContain("disconnects");
      expect(q("confirm-delete-dont-ask-again")).toBeNull();
      expect(deleteRemoteAgent).not.toHaveBeenCalled();
    });

    it("omits the disconnect warning for a disconnected agent", async () => {
      await render("disconnected");
      await openMenuAndSelect(header(), "context-agent-delete");
      expect(q("confirm-delete-dialog")?.textContent).not.toContain("disconnects");
    });

    it("cancel keeps the agent; confirm deletes it", async () => {
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      await click("confirm-delete-cancel");
      expect(q("confirm-delete-dialog")).toBeNull();
      expect(deleteRemoteAgent).not.toHaveBeenCalled();

      await openMenuAndSelect(header(), "context-agent-delete");
      await click("confirm-delete-confirm");
      expect(deleteRemoteAgent).toHaveBeenCalledWith(AGENT_ID);
    });
  });

  describe("what stays on the host (#7124)", () => {
    function hostSession(id: string, holder: AgentHostSessionInfo["holder"]): AgentHostSessionInfo {
      return {
        sessionId: id,
        title: id,
        type: "shell",
        status: "running",
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        holder,
        definitionId: null,
      };
    }

    function runBackground(...defs: string[]) {
      useAppStore.setState({
        persistentSessions: Object.fromEntries(
          defs.map((d) => [
            `${AGENT_ID}:${d}`,
            {
              connectionId: `${AGENT_ID}:${d}`,
              sessionId: null,
              state: "running",
              attachedTabIds: [],
            },
          ])
        ),
      });
    }

    it("names what keeps running, with counts, and offers Stop and delete", async () => {
      runBackground("bg1", "bg2");
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      const dialog = q("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Delete agent “Prod Agent”?");
      expect(dialog?.textContent).toContain(
        "2 background sessions keep running on host.example.com, and termiHub can no longer reach them."
      );
      expect(dialog?.textContent).toContain("The agent stays installed there.");
      expect(q("confirm-delete-confirm")?.textContent).toBe("Stop and delete");
      expect(q("confirm-delete-alternate")?.textContent).toBe("Delete");
    });

    it("Delete alone leaves them running and deletes at once", async () => {
      runBackground("bg1");
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      await click("confirm-delete-alternate");
      expect(deleteRemoteAgent).toHaveBeenCalledWith(AGENT_ID);
      expect(mockClose).not.toHaveBeenCalled();
      expect(shutdownRemoteAgent).not.toHaveBeenCalled();
      expect(q("confirm-delete-dialog")).toBeNull();
    });

    it("Stop and delete stops this computer's sessions, shuts down, then deletes", async () => {
      runBackground("bg1");
      mockListHost.mockResolvedValue({
        supported: true,
        sessions: [
          hostSession("s1", "none"),
          hostSession("s2", "self"),
          hostSession("s3", "other"),
        ],
      });
      mockClose.mockResolvedValue(undefined);
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      await click("confirm-delete-confirm");
      expect(mockClose).toHaveBeenCalledWith(AGENT_ID, "s1");
      expect(mockClose).toHaveBeenCalledWith(AGENT_ID, "s2");
      // Another desktop still reaches its own session.
      expect(mockClose).not.toHaveBeenCalledWith(AGENT_ID, "s3");
      expect(shutdownRemoteAgent).toHaveBeenCalledWith(AGENT_ID);
      expect(deleteRemoteAgent).toHaveBeenCalledWith(AGENT_ID);
      expect(shutdownRemoteAgent.mock.invocationCallOrder[0]).toBeLessThan(
        deleteRemoteAgent.mock.invocationCallOrder[0]
      );
    });

    it("keeps the agent when a session cannot be stopped", async () => {
      runBackground("bg1");
      mockListHost.mockResolvedValue({ supported: true, sessions: [hostSession("s1", "none")] });
      mockClose.mockRejectedValue(new Error("busy"));
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      await click("confirm-delete-confirm");
      expect(shutdownRemoteAgent).not.toHaveBeenCalled();
      expect(deleteRemoteAgent).not.toHaveBeenCalled();
      expect(q("confirm-delete-dialog")).not.toBeNull();
    });

    it("offers plain Delete when nothing runs", async () => {
      await render("connected");
      await openMenuAndSelect(header(), "context-agent-delete");
      expect(q("confirm-delete-dialog")?.textContent).toContain(
        "The agent stays installed on host.example.com."
      );
      expect(q("confirm-delete-confirm")?.textContent).toBe("Delete");
      expect(q("confirm-delete-alternate")).toBeNull();
    });

    it("still says what stays for a disconnected agent", async () => {
      await render("disconnected");
      await openMenuAndSelect(header(), "context-agent-delete");
      expect(q("confirm-delete-dialog")?.textContent).toContain(
        "Whatever it runs on host.example.com keeps running there"
      );
      expect(q("confirm-delete-alternate")).toBeNull();
    });
  });

  describe("agent saved connection", () => {
    it("confirms before deleting; cancel keeps it, confirm hides it and deletes it later", async () => {
      await render();
      await openMenuAndSelect(defRow(), "context-agent-def-delete");
      expect(q("confirm-delete-dialog")?.textContent).toContain("Delete connection “Build Box”?");
      expect(q("confirm-delete-dialog")?.textContent).toContain("You can undo it right after.");
      await click("confirm-delete-cancel");
      expect(deleteAgentDef).not.toHaveBeenCalled();

      await openMenuAndSelect(defRow(), "context-agent-def-delete");
      await click("confirm-delete-confirm");
      expect(q("agent-definition-d1")).toBeNull();
      expect(deleteAgentDef).not.toHaveBeenCalled();
      await act(() => flushPendingDeletes());
      expect(deleteAgentDef).toHaveBeenCalledWith(AGENT_ID, "d1");
    });

    it("Undo brings the connection back and never deletes it (#7909)", async () => {
      toastInfo.mockClear();
      await render();
      await openMenuAndSelect(defRow(), "context-agent-def-delete");
      await click("confirm-delete-confirm");
      const [message, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick(): void } }];
      expect(message).toBe("Deleted connection “Build Box”");
      act(() => opts.action.onClick());
      expect(q("agent-definition-d1")).not.toBeNull();
      await act(() => flushPendingDeletes());
      expect(deleteAgentDef).not.toHaveBeenCalled();
    });
  });

  describe("agent folder", () => {
    it("confirms before deleting and says its connections move up", async () => {
      await render();
      await openMenuAndSelect(folderRow(), "context-agent-folder-delete");
      const dialog = q("confirm-delete-dialog");
      expect(dialog?.textContent).toContain("Servers");
      expect(dialog?.textContent).toContain("1 connection will move");
      await click("confirm-delete-cancel");
      expect(deleteAgentFolder).not.toHaveBeenCalled();

      await openMenuAndSelect(folderRow(), "context-agent-folder-delete");
      await click("confirm-delete-confirm");
      // The folder hides at once; its connection shows at the top level.
      expect(folderRow()).toBeUndefined();
      expect(q("agent-definition-d2")).not.toBeNull();
      expect(deleteAgentFolder).not.toHaveBeenCalled();
      await act(() => flushPendingDeletes());
      expect(deleteAgentFolder).toHaveBeenCalledWith(AGENT_ID, "f1");
    });

    it("Undo brings the folder back (#7909)", async () => {
      toastInfo.mockClear();
      await render();
      await openMenuAndSelect(folderRow(), "context-agent-folder-delete");
      await click("confirm-delete-confirm");
      const [message, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick(): void } }];
      expect(message).toBe("Deleted folder “Servers”");
      act(() => opts.action.onClick());
      expect(folderRow()).toBeDefined();
      await act(() => flushPendingDeletes());
      expect(deleteAgentFolder).not.toHaveBeenCalled();
    });
  });
});
