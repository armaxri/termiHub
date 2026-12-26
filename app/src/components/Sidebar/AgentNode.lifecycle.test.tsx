/**
 * Tests for agent lifecycle stage 3 (#1237): the connected agent header
 * surfaces two distinct intents.
 *
 *  - **Disconnect** → `disconnect_agent`: drops the transport, leaves
 *    persistent daemon-backed remote sessions running (they re-list on the next
 *    connect). Must NOT call `shutdown_agent`.
 *  - **Shut down agent…** → asks first (#7123), then `shutdown_agent`: stops
 *    the agent; background sessions keep running, which the toast says.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { currentAgentsView } from "@/store/agentsBridge";
import { openAgentMoreMenu } from "@/test/agentMoreMenu";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";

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

const disconnectAgentMock = vi.fn((..._args: unknown[]) => Promise.resolve());
const shutdownAgentMock = vi.fn((..._args: unknown[]) => Promise.resolve(3));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
  disconnectAgent: (...args: unknown[]) => disconnectAgentMock(...args),
  shutdownAgent: (...args: unknown[]) => shutdownAgentMock(...args),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
// Stub the Radix-backed Tooltip to a passthrough so these isolated renders do
// not need the app-root TooltipProvider, and stub `toast` so we can assert the
// Shutdown success feedback carries the detached-session count.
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
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
      loading: vi.fn(),
      dismiss: vi.fn(),
      promise: vi.fn(),
    },
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/classifyAgentError", () => ({
  classifyAgentError: vi.fn((e) => ({ type: "unknown", message: String(e) })),
}));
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

const AGENT_ID = "agent-lifecycle-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Test Agent",
    config: {
      host: "host.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
    },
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

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

setupAgentsRegion();

describe("AgentNode — Disconnect vs Shut down agent (#1237, #7123)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedAgentsRegion({ remoteAgents: [makeAgent()] });
    disconnectAgentMock.mockClear();
    shutdownAgentMock.mockClear();
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function render(): void {
    act(() => {
      root.render(React.createElement(AgentNode, { agent: makeAgent() }));
    });
  }

  it("exposes a Disconnect control that routes to disconnect_agent only", async () => {
    render();

    await openAgentMoreMenu(AGENT_ID);
    const btn = document.querySelector(
      `[data-testid="agent-disconnect-${AGENT_ID}"]`
    ) as HTMLButtonElement | null;
    expect(btn).not.toBeNull();

    act(() => {
      btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(disconnectAgentMock).toHaveBeenCalledTimes(1);
    expect(disconnectAgentMock).toHaveBeenCalledWith(AGENT_ID);
    // Detach must never stop the remote sessions.
    expect(shutdownAgentMock).not.toHaveBeenCalled();
  });

  it("a failed Disconnect shows one error toast and keeps the agent connected (#5278)", async () => {
    disconnectAgentMock.mockRejectedValueOnce(new Error("agent hung"));
    render();

    await openAgentMoreMenu(AGENT_ID);
    const btn = document.querySelector(
      `[data-testid="agent-disconnect-${AGENT_ID}"]`
    ) as HTMLButtonElement | null;
    act(() => {
      btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    await flush();

    // Driven through the real store action: exactly one toast, from the caller.
    expect(disconnectAgentMock).toHaveBeenCalledWith(AGENT_ID);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith("Couldn't disconnect agent — agent hung");
    expect(toastSuccess).not.toHaveBeenCalled();
    // The agent was not disconnected, so the region must not claim it was.
    const agent = currentAgentsView().remoteAgents.find((a) => a.id === AGENT_ID);
    expect(agent?.connectionState).toBe("connected");
  });

  /** Click a menu entry (by test id) and let the handlers settle. */
  async function clickEntry(testId: string): Promise<void> {
    const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    expect(el).not.toBeNull();
    act(() => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
  }

  function dialog(): HTMLElement | null {
    return document.querySelector('[data-testid="confirm-agent-shutdown-dialog"]');
  }

  it("labels the menu entries with plain verbs, no parentheses (#7123)", async () => {
    render();
    await openAgentMoreMenu(AGENT_ID);
    const disconnect = document.querySelector(`[data-testid="agent-disconnect-${AGENT_ID}"]`);
    const shutdown = document.querySelector(`[data-testid="agent-shutdown-${AGENT_ID}"]`);
    // Each says what it does, so the two read apart (#8522).
    expect(disconnect?.textContent).toBe(
      "DisconnectOnly this termiHub disconnects; the agent keeps running."
    );
    expect(shutdown?.textContent).toBe("Shut down agent…Stops the agent on the host.");
  });

  it("leads with the work and ends with Disconnect, then Shut down (#8522)", async () => {
    render();
    await openAgentMoreMenu(AGENT_ID);
    const menu = document.querySelector(`[data-testid="agent-more-menu-${AGENT_ID}"]`);
    const ids = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map(
      (el) => el.getAttribute("data-testid") ?? ""
    );
    const at = (name: string) => ids.indexOf(`agent-${name}-${AGENT_ID}`);
    expect(at("new-shell")).toBe(0);
    expect(at("running-sessions")).toBeGreaterThan(ids.indexOf(`agent-new-folder-${AGENT_ID}`));
    expect(at("disconnect")).toBeGreaterThan(at("refresh"));
    expect(at("shutdown")).toBe(at("disconnect") + 1);
    expect(at("shutdown")).toBeLessThan(at("edit"));
  });

  it("opens the agent's crash reports from Crash reports… (#9170)", async () => {
    useDiagnosticsDialogStore.setState({ viewedAgentReportsOf: null });
    render();
    await openAgentMoreMenu(AGENT_ID);
    const item = document.querySelector(`[data-testid="agent-crash-reports-${AGENT_ID}"]`);
    expect(item?.textContent).toBe("Crash reports…");
    await clickEntry(`agent-crash-reports-${AGENT_ID}`);
    expect(useDiagnosticsDialogStore.getState().viewedAgentReportsOf).toBe(AGENT_ID);
  });

  it("Shut down's confirm says the agent stops on the host (#8522)", async () => {
    render();
    await openAgentMoreMenu(AGENT_ID);
    await clickEntry(`agent-shutdown-${AGENT_ID}`);
    expect(dialog()?.textContent).toContain("This stops the agent on the host.");
  });

  it("Shut down agent from the … menu asks first and runs nothing on Cancel (#7123)", async () => {
    render();
    await openAgentMoreMenu(AGENT_ID);
    await clickEntry(`agent-shutdown-${AGENT_ID}`);

    expect(shutdownAgentMock).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Shut down the agent on “Test Agent”?");

    await clickEntry("confirm-dialog-cancel");
    expect(dialog()).toBeNull();
    expect(shutdownAgentMock).not.toHaveBeenCalled();
  });

  it("Shut down agent from the context menu asks first too (#7123)", async () => {
    render();
    const header = document.querySelector(
      `[data-testid="agent-header-${AGENT_ID}"]`
    ) as HTMLElement;
    await act(async () => {
      header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flush();
    expect(document.querySelector('[data-testid="context-agent-shutdown"]')?.textContent).toBe(
      "Shut down agent…Stops the agent on the host."
    );
    await clickEntry("context-agent-shutdown");

    expect(shutdownAgentMock).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    await clickEntry("confirm-dialog-confirm");
    await flush();
    expect(shutdownAgentMock).toHaveBeenCalledWith(AGENT_ID);
  });

  it("the confirm states that background sessions keep running, then the toast says so", async () => {
    useAppStore.setState({
      persistentSessions: {
        [`${AGENT_ID}:def-1`]: {
          connectionId: `${AGENT_ID}:def-1`,
          sessionId: "s1",
          state: "running",
          attachedTabIds: [],
        },
        [`${AGENT_ID}:def-2`]: {
          connectionId: `${AGENT_ID}:def-2`,
          sessionId: "s2",
          state: "running",
          attachedTabIds: [],
        },
      },
    });
    render();
    await openAgentMoreMenu(AGENT_ID);
    await clickEntry(`agent-shutdown-${AGENT_ID}`);
    expect(dialog()?.textContent).toContain(
      "2 background sessions keep running and reattach when you connect again."
    );
    expect(dialog()?.textContent).not.toContain("stops all remote sessions");

    await clickEntry("confirm-dialog-confirm");
    await flush();

    expect(shutdownAgentMock).toHaveBeenCalledTimes(1);
    expect(shutdownAgentMock).toHaveBeenCalledWith(AGENT_ID);
    expect(disconnectAgentMock).not.toHaveBeenCalled();
    // Truthful: names the agent and what kept running, never "stopped".
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastSuccess).toHaveBeenCalledWith("Shut down the agent on “Test Agent”", {
      description: "2 background sessions keep running.",
    });
  });

  it("raises no toast when no background session keeps running", async () => {
    render();
    await openAgentMoreMenu(AGENT_ID);
    await clickEntry(`agent-shutdown-${AGENT_ID}`);
    await clickEntry("confirm-dialog-confirm");
    await flush();

    expect(shutdownAgentMock).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a failed shutdown reports one failure naming the agent", async () => {
    shutdownAgentMock.mockRejectedValueOnce(new Error("agent hung"));
    render();
    await openAgentMoreMenu(AGENT_ID);
    await clickEntry(`agent-shutdown-${AGENT_ID}`);
    await clickEntry("confirm-dialog-confirm");
    await flush();
    await flush();

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't shut down the agent on “Test Agent” — agent hung"
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("appStore — shutdownRemoteAgent (#1237)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentSessions: {
        [AGENT_ID]: [
          { sessionId: "s1", title: "s", type: "shell", status: "running", attached: false },
        ],
      },
    });
    disconnectAgentMock.mockClear();
    shutdownAgentMock.mockClear();
    toastSuccess.mockClear();
  });

  it("returns the detached_sessions count and marks the agent disconnected", async () => {
    const count = await useAppStore.getState().shutdownRemoteAgent(AGENT_ID);

    expect(shutdownAgentMock).toHaveBeenCalledWith(AGENT_ID);
    expect(count).toBe(3);
    const agent = currentAgentsView().remoteAgents.find((a) => a.id === AGENT_ID);
    expect(agent?.connectionState).toBe("disconnected");
    expect(currentAgentsView().agentSessions[AGENT_ID]).toEqual([]);
  });
});
