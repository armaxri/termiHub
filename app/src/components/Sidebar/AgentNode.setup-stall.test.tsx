/**
 * A stalled agent setup on its row (#6692): the row shows how long the
 * install has run, and once it has sent no step for a minute it says so and
 * offers Cancel setup, which stops the backend part, ends the setup's
 * terminal session and puts the row back to what it offered before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";

// --- mocks required by AgentNode --------------------------------------------

const cancelAgentSetup = vi.fn(async (_agentId: string) => true);
const closeTerminal = vi.fn(async (_sessionId: string, _intentional?: boolean) => undefined);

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
  cancelAgentSetup: (agentId: string) => cancelAgentSetup(agentId),
  closeTerminal: (sessionId: string, intentional?: boolean) =>
    closeTerminal(sessionId, intentional),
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

const AGENT_ID = "agent-row-state-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "sys-pr-agent-5c12d808",
    config: {
      host: "host.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      password: "secret",
    },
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

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return container.querySelector<T>(`[data-testid="${id}"]`);
}

// The reason line's step is the row's one Set up action (#6721).
const setupButton = () => byTestId<HTMLButtonElement>(`agent-reason-step-setup-${AGENT_ID}`);
/** The row's one mark while a setup installs the agent (#8251): "Installing… 0:42". */
const installingMarker = () => {
  const mark = byTestId(`agent-state-${AGENT_ID}`);
  return mark?.getAttribute("aria-label")?.startsWith("Installing…") ? mark : null;
};

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const NOT_INSTALLED = "[thub-code:agent_missing] termihub-agent: not found";

function setPhase(phase: "installing" | "installed" | null): void {
  act(() => {
    if (phase === null) useAgentSetupStatus.getState().clear(AGENT_ID);
    else if (phase === "installing") useAgentSetupStatus.getState().markInstalling(AGENT_ID);
    else useAgentSetupStatus.getState().applyProgress(AGENT_ID, "done");
  });
}

// --- tests -------------------------------------------------------------------

setupAgentsRegion();

describe("AgentNode — a stalled setup shows its time and a way out (#6692)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(5_000_000);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAgentSetupStatus.setState({ phases: {}, tabs: {}, installingSince: {}, lastActivityAt: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  /** The elapsed time the installing mark says (#6692, #8251). */
  const elapsed = () =>
    installingMarker()?.getAttribute("aria-label")?.replace("Installing…", "") ?? null;
  const stallLine = () => byTestId(`agent-setup-stalled-${AGENT_ID}`);

  it("shows the elapsed time beside Installing…", () => {
    renderAgent(makeAgent({ lastError: NOT_INSTALLED }));
    setPhase("installing");
    act(() => vi.advanceTimersByTime(42_000));
    expect(installingMarker()).not.toBeNull();
    expect(elapsed()?.trim()).toBe("0:42");
    expect(stallLine()).toBeNull();
  });

  it("says the setup may be stuck after a minute without a step", () => {
    renderAgent(makeAgent({ lastError: NOT_INSTALLED }));
    setPhase("installing");
    act(() => vi.advanceTimersByTime(30_000));
    // A step keeps it alive.
    act(() => useAgentSetupStatus.getState().applyProgress(AGENT_ID, "sent"));
    act(() => vi.advanceTimersByTime(59_000));
    expect(stallLine()).toBeNull();
    act(() => vi.advanceTimersByTime(66_000));
    expect(elapsed()?.trim()).toBe("2:35");
    expect(stallLine()?.textContent).toContain(
      "No progress from the setup on host.example.com for 2:05. It may be stuck."
    );
    expect(byTestId(`agent-setup-stalled-cancel-${AGENT_ID}`)?.textContent).toBe("Cancel setup");
  });

  it("Cancel setup stops the backend, ends the setup session and restores the row", async () => {
    renderAgent(makeAgent({ lastError: NOT_INSTALLED }));
    act(() =>
      useAgentSetupStatus.getState().registerSetupTab("setup-tab", {
        agentId: AGENT_ID,
        agentName: "agent",
        sessionId: "setup-session",
        reportsExit: true,
      })
    );
    setPhase("installing");
    act(() => vi.advanceTimersByTime(61_000));

    await act(async () => {
      byTestId<HTMLButtonElement>(`agent-setup-stalled-cancel-${AGENT_ID}`)!.click();
    });
    await settle();

    expect(cancelAgentSetup).toHaveBeenCalledWith(AGENT_ID);
    expect(closeTerminal).toHaveBeenCalledWith("setup-session", true);
    expect(useAgentSetupStatus.getState().tabs["setup-tab"].progress).toEqual({
      kind: "cancelled",
    });
    expect(installingMarker()).toBeNull();
    expect(stallLine()).toBeNull();
    // Back to what the row offered before the setup: Set up agent.
    expect(setupButton()).not.toBeNull();
  });
});
