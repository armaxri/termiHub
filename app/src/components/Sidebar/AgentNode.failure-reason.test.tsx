/**
 * A failed agent says why in a row under its header, with the next step
 * (#6160), not only in the Reconnect button's tooltip.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useAppStore } from "@/store/appStore";
import { requestAgentRowAction } from "./AgentNode/agentRowRequest";
import { flushAsync } from "@/test/flushAsync";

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
  // An unencrypted key: a key agent connects without a prompt (#10130).
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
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
  listAvailableShells: vi.fn(() => Promise.resolve(["zsh"])),
}));

const clipboard = vi.hoisted(() => ({ writeText: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => clipboard);

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  fireAndForget: (promise: Promise<unknown>) => void promise,
}));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: vi.fn(() =>
    Promise.resolve({ usedStoredCredential: false, password: null })
  ),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
  // Connect resolves its secret as agent Test does (#10130).
  ensureCredentialStoreUnlockedForConnect: vi.fn(() => Promise.resolve("unlocked")),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({
  ConnectionErrorDialog: ({ open }: { open: boolean }) =>
    open ? React.createElement("div", { "data-testid": "connection-error-dialog" }) : null,
}));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

// The header's other action buttons wrap their icons in the Radix-backed
// Tooltip, which needs a TooltipProvider. Stub it to a passthrough so these
// isolated renders don't require the app-root provider — the Reconnect button
// carries its help text via a native `title`, not this primitive.
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, Tooltip: ({ children }: { children: React.ReactNode }) => children };
});

// --- helpers -----------------------------------------------------------------

const AGENT_ID = "agent-failure-row";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Edge gateway",
    config: { host: "edge.example", port: 22, username: "ops", authMethod: "password" },
    connectionState: "disconnected",
    isExpanded: false,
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

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const reasonRow = () => q(`agent-reason-${AGENT_ID}`);

setupAgentsRegion();

describe("AgentNode — a failed agent says why in its row (#6160)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAgentSetupStatus.setState({ phases: {}, tabs: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the reason and its next step under the header, without hovering", () => {
    renderAgent(makeAgent({ lastError: "[thub-code:unreachable] connect timed out" }));
    expect(reasonRow()?.textContent).toContain("Host unreachable: edge.example.");
    expect(q(`agent-reason-step-edit-${AGENT_ID}`)?.textContent).toBe("Edit remote agent");
    expect(q(`agent-reason-step-details-${AGENT_ID}`)?.textContent).toBe("Show error");
  });

  it("offers Set up agent for a host without the agent", () => {
    renderAgent(makeAgent({ lastError: "[thub-code:agent_missing] not found" }));
    expect(reasonRow()?.textContent).toContain("not installed on edge.example");
    expect(q(`agent-reason-step-setup-${AGENT_ID}`)).not.toBeNull();
  });

  it("Show error opens the full error", () => {
    renderAgent(makeAgent({ lastError: "Broken pipe (os error 32)" }));
    act(() => q(`agent-reason-step-details-${AGENT_ID}`)!.click());
    expect(q("connection-error-dialog")).not.toBeNull();
  });

  it("shows no reason while connected, or while a setup installs it", () => {
    renderAgent(
      makeAgent({ connectionState: "connected", lastError: "[thub-code:unreachable] x" })
    );
    expect(reasonRow()).toBeNull();
    act(() => useAgentSetupStatus.getState().markInstalling(AGENT_ID));
    renderAgent(makeAgent({ lastError: "[thub-code:agent_missing] x" }));
    expect(reasonRow()).toBeNull();
  });

  it("shows no reason for an agent that never failed", () => {
    renderAgent(makeAgent());
    expect(reasonRow()).toBeNull();
  });

  // The same kinds and next steps as a terminal tab (#6591).
  it("Edit connection opens the settings on the port after a refused connect", () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    renderAgent(makeAgent({ lastError: "[thub-code:refused] Connection refused (os error 61)" }));
    expect(reasonRow()?.textContent).toContain("Connection refused by edge.example.");
    act(() => q(`agent-reason-step-edit-${AGENT_ID}`)!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      AGENT_ID,
      undefined,
      expect.objectContaining({ field: "port" })
    );
  });

  it("says a timeout in the tab's words, with Edit connection", () => {
    renderAgent(makeAgent({ lastError: "[thub-code:timeout] timed out after 10s" }));
    expect(reasonRow()?.textContent).toContain("Timed out connecting to edge.example.");
    expect(q(`agent-reason-step-edit-${AGENT_ID}`)).not.toBeNull();
  });

  it("offers Review key for a rejected host key", () => {
    renderAgent(makeAgent({ lastError: "[thub-code:host_key_untrusted] rejected" }));
    expect(reasonRow()?.textContent).toContain("You rejected the host key of edge.example.");
    expect(q(`agent-reason-step-review-key-${AGENT_ID}`)?.textContent).toBe("Review key");
  });

  it("copies the ssh-agent start command when the SSH agent is not ready", async () => {
    renderAgent(
      makeAgent({ lastError: "[thub-code:agent_auth_failed] SSH agent connect failed: x" })
    );
    expect(reasonRow()?.textContent).toContain(
      "Your SSH key agent isn't running or has no keys on this computer."
    );
    expect(q(`agent-reason-step-copy-command-${AGENT_ID}`)?.textContent).toBe(
      "Copy ssh-agent command"
    );
    await act(async () => q(`agent-reason-step-copy-command-${AGENT_ID}`)!.click());
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(String((clipboard.writeText.mock.calls[0] as unknown[])[0])).toContain("ssh-agent");
  });

  // The local ssh-agent, set up as an SSH connection's editor does (#9467).
  it("leads with Set up SSH agent, which opens the shared setup tab", async () => {
    const addTab = vi.fn();
    useAppStore.setState({ addTab });
    renderAgent(makeAgent({ lastError: "[thub-code:agent_auth_failed] SSH agent connect failed" }));
    const steps = q(`agent-reason-steps-${AGENT_ID}`)!.querySelectorAll("button");
    expect(Array.from(steps, (b) => b.textContent)).toEqual([
      "Set up SSH agent",
      "Copy ssh-agent command",
      "Edit remote agent",
      "Show error",
    ]);
    await act(async () => q(`agent-reason-step-ssh-agent-setup-${AGENT_ID}`)!.click());
    await act(() => flushAsync());
    expect(addTab).toHaveBeenCalledTimes(1);
    const [title, type, config] = addTab.mock.calls[0];
    expect(title).toBe("Set up SSH agent");
    expect(type).toBe("local");
    expect(JSON.stringify(config)).toContain("ssh-add");
  });

  // The step that usually fixes a drop or a timeout, as a service row's Retry
  // (#9167): it runs the header's Reconnect.
  describe("Reconnect (#9167)", () => {
    const keyAgent = (overrides: Partial<RemoteAgentDefinition>) =>
      makeAgent({
        config: { host: "edge.example", port: 22, username: "ops", authMethod: "key" },
        ...overrides,
      });
    const settle = () => act(() => flushAsync());

    it("a failed agent's row offers Reconnect first, and it reconnects", async () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({ connectRemoteAgent: connect });
      renderAgent(keyAgent({ lastError: "[thub-code:timeout] timed out after 10s" }));
      const steps = q(`agent-reason-steps-${AGENT_ID}`)!.querySelectorAll("button");
      expect(Array.from(steps, (b) => b.textContent)).toEqual([
        "Reconnect",
        "Edit remote agent",
        "Ping host",
        "Show error",
      ]);
      await act(async () => q(`agent-reason-step-reconnect-${AGENT_ID}`)!.click());
      await settle();
      expect(connect).toHaveBeenCalledWith(AGENT_ID, undefined);
    });

    it("a reconnect that gave up offers Reconnect beside Show error", () => {
      renderAgent(keyAgent({ lastError: "Connection timed out after 3 attempts" }));
      expect(q(`agent-reason-step-reconnect-${AGENT_ID}`)?.textContent).toBe("Reconnect");
      expect(q(`agent-reason-step-details-${AGENT_ID}`)).not.toBeNull();
    });

    it("a drop with no error says it was lost, with Reconnect", () => {
      renderAgent(keyAgent({ connectionState: "connected" }));
      expect(reasonRow()).toBeNull();
      renderAgent(keyAgent({ connectionState: "disconnected" }));
      expect(reasonRow()?.textContent).toContain("Lost the connection to edge.example.");
      expect(q(`agent-reason-step-reconnect-${AGENT_ID}`)).not.toBeNull();
      expect(q(`agent-reason-step-details-${AGENT_ID}`)).toBeNull();
    });

    it("offers no Reconnect where a step fixes it", () => {
      renderAgent(keyAgent({ lastError: "[thub-code:auth_failed] denied" }));
      expect(q(`agent-reason-step-edit-${AGENT_ID}`)).not.toBeNull();
      expect(q(`agent-reason-step-reconnect-${AGENT_ID}`)).toBeNull();
    });

    it("the lost toast's Reconnect runs the row's Reconnect", async () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      useAppStore.setState({ connectRemoteAgent: connect });
      renderAgent(keyAgent({ lastError: "Connection timed out after 3 attempts" }));
      await act(async () => requestAgentRowAction(AGENT_ID, "reconnect"));
      await settle();
      expect(connect).toHaveBeenCalledWith(AGENT_ID, undefined);
    });
  });
});
