/**
 * A reconnecting agent row (#7125): it offers Stop reconnecting inline and in
 * its context menu, hides the actions the backend refuses while the link is
 * down, names the cause of the drop, and says Abort for an in-flight connect.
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
import { recordAgentReconnectCause, resetAgentReconnectCauses } from "@/store/agentReconnectCause";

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

const cancelConnectMock = vi.fn((..._args: unknown[]) => Promise.resolve(true));
const disconnectAgentMock = vi.fn((..._args: unknown[]) => Promise.resolve());
const shutdownAgentMock = vi.fn((..._args: unknown[]) => Promise.resolve(3));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: (...args: unknown[]) => cancelConnectMock(...args),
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

const AGENT_ID = "agent-reconnecting-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Build box",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "reconnecting",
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

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

async function openContextMenu(): Promise<void> {
  const header = byTestId(`agent-header-${AGENT_ID}`) as HTMLElement;
  await act(async () => {
    header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flush();
}

setupAgentsRegion();

describe("AgentNode — a reconnecting agent row (#7125)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    resetAgentReconnectCauses();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function render(agent: RemoteAgentDefinition = makeAgent()): void {
    seedAgentsRegion({ remoteAgents: [agent] });
    act(() => {
      root.render(React.createElement(AgentNode, { agent }));
    });
  }

  it("shows an inline Stop reconnecting that disconnects the agent", async () => {
    render();
    const btn = byTestId(`agent-stop-reconnecting-${AGENT_ID}`) as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.getAttribute("aria-label")).toBe("Stop reconnecting");

    await act(async () => btn.click());
    await flush();

    expect(disconnectAgentMock).toHaveBeenCalledWith(AGENT_ID);
    expect(shutdownAgentMock).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("names the agent when Stop reconnecting fails", async () => {
    disconnectAgentMock.mockRejectedValueOnce(new Error("agent hung"));
    render();
    await act(async () => (byTestId(`agent-stop-reconnecting-${AGENT_ID}`) as HTMLElement).click());
    await flush();
    await flush();
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't stop reconnecting to “Build box” — agent hung"
    );
  });

  it.each(["connected", "connecting", "disconnected"] as const)(
    "offers no Stop reconnecting while %s",
    (connectionState) => {
      render(makeAgent({ connectionState }));
      expect(byTestId(`agent-stop-reconnecting-${AGENT_ID}`)).toBeNull();
    }
  );

  it("offers Stop reconnecting, Edit and Delete in its menu, not the refused actions", async () => {
    render();
    await openContextMenu();

    expect(byTestId("context-agent-stop-reconnecting")?.textContent).toBe("Stop reconnecting");
    expect(byTestId("context-agent-edit")).not.toBeNull();
    expect(byTestId("context-agent-delete")).not.toBeNull();
    for (const hidden of [
      "context-agent-shutdown",
      "context-agent-running-sessions",
      "context-agent-refresh",
      "context-agent-update",
      "context-agent-new-shell",
      "context-agent-disconnect",
      "context-agent-connect",
      "context-agent-cancel-connect",
    ]) {
      expect(byTestId(hidden), hidden).toBeNull();
    }

    await act(async () => (byTestId("context-agent-stop-reconnecting") as HTMLElement).click());
    await flush();
    expect(disconnectAgentMock).toHaveBeenCalledWith(AGENT_ID);
  });

  it("keeps the connected menu for a connected agent", async () => {
    render(makeAgent({ connectionState: "connected" }));
    await openContextMenu();
    expect(byTestId("context-agent-shutdown")).not.toBeNull();
    expect(byTestId("context-agent-running-sessions")).not.toBeNull();
    expect(byTestId("context-agent-stop-reconnecting")).toBeNull();
    // Disconnect draws the one Disconnect glyph, the unplug (#8275).
    expect(byTestId("context-agent-disconnect")?.querySelector("svg.lucide-unplug")).not.toBeNull();
  });

  it("shows plain Reconnecting… without a known cause", () => {
    render();
    expect(byTestId(`agent-reconnecting-line-${AGENT_ID}`)?.textContent).toBe("Reconnecting…");
  });

  it("names the cause first when the reconnect event carried one", () => {
    render();
    act(() =>
      recordAgentReconnectCause(AGENT_ID, "reconnecting", "Agent process exited with status 1")
    );
    expect(byTestId(`agent-reconnecting-line-${AGENT_ID}`)?.textContent).toBe(
      "Agent process exited with status 1 — reconnecting…"
    );
  });

  it("says Abort for an in-flight connect, in the button and the menu", async () => {
    render(makeAgent({ connectionState: "connecting" }));
    expect(byTestId(`agent-cancel-connect-${AGENT_ID}`)?.getAttribute("aria-label")).toBe("Abort");
    await openContextMenu();
    expect(byTestId("context-agent-cancel-connect")?.textContent).toBe("Abort");
  });

  it("names the agent when Abort fails", async () => {
    cancelConnectMock.mockRejectedValueOnce(new Error("no connect in flight"));
    render(makeAgent({ connectionState: "connecting" }));
    await act(async () => (byTestId(`agent-cancel-connect-${AGENT_ID}`) as HTMLElement).click());
    await flush();
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't abort the connect to “Build box” — no connect in flight"
    );
  });
});
