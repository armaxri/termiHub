/**
 * A failed agent connect says why in its row and opens no dialog by itself
 * (#6184). The row is the announcement: a toast speaks only when the row is
 * not on screen (#10133, the rule of #9169), with the palette connect's
 * Retry or Sign in again… and the link Show agent. The full error stays one
 * click away: the row's Show error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { useAppStore } from "@/store/appStore";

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
  return {
    ...actual,
    Tooltip: ({ children }: { children: React.ReactNode }) => children,
    toast: Object.assign(vi.fn(), {
      error: vi.fn(),
      failure: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    }),
  };
});
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: vi.fn() }));

// --- helpers -----------------------------------------------------------------

const AGENT_ID = "agent-connect-failure";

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
const dialog = () => document.querySelector('[data-testid="connection-error-dialog"]');
const toastError = async () => vi.mocked((await import("@/components/ui")).toast.failure);

/** Click Connect and let the failed attempt settle. */
async function failConnect(error: string) {
  vi.mocked(connectAgentWithCredentials).mockRejectedValueOnce(new Error(error));
  await act(async () => {
    q(`agent-connect-${AGENT_ID}`)!.click();
  });
}

setupAgentsRegion();

const initialLayout = useAppStore.getState().layoutConfig;

/** Hide the sidebar, as while the connect runs the user hid it (#10133). */
function hideSidebar() {
  useAppStore.setState({ layoutConfig: { ...initialLayout, sidebarVisible: false } });
}

describe("AgentNode — a failed connect shows the row, no dialog (#6184)", () => {
  beforeEach(() => {
    useAppStore.setState({
      layoutConfig: { ...initialLayout, sidebarVisible: true },
      sidebarView: "connections",
      sidebarCollapsed: false,
      sidebarNarrow: false,
    });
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

  it("opens no dialog by itself and says why in the row", async () => {
    renderAgent(makeAgent());
    await failConnect("[thub-code:unreachable] connect timed out");
    expect(dialog()).toBeNull();
    expect(q(`agent-reason-${AGENT_ID}`)?.textContent).toContain("Host unreachable: edge.example.");
  });

  // #10133: the user started it from the row, so the row says it, once.
  it("raises no toast while the row shows: its reason line says it", async () => {
    renderAgent(makeAgent());
    await failConnect("[thub-code:timeout] timed out");
    expect(await toastError()).not.toHaveBeenCalled();
    expect(q(`agent-reason-${AGENT_ID}`)?.textContent).toContain("Timed out connecting to");
  });

  it("toasts as the palette connect does when the sidebar is hidden: Retry and Show agent", async () => {
    renderAgent(makeAgent());
    hideSidebar();
    await failConnect("[thub-code:timeout] timed out");
    const error = await toastError();
    expect(error).toHaveBeenCalledOnce();
    const [options] = error.mock.calls[0];
    expect(options).toEqual({
      id: `agent-connect-failure-${AGENT_ID}`,
      title: "Couldn't connect to “Edge gateway”",
      reason: "Timed out connecting to edge.example.",
      retry: expect.any(Function),
      retryTestId: `agent-connect-retry-${AGENT_ID}`,
      link: {
        label: "Show agent",
        onClick: expect.any(Function),
        testId: `agent-connect-show-${AGENT_ID}`,
      },
    });
    // Retry connects again.
    vi.mocked(connectAgentWithCredentials).mockResolvedValueOnce(true);
    await act(async () => options.retry!());
    expect(vi.mocked(connectAgentWithCredentials)).toHaveBeenCalledTimes(2);
  });

  it("toasts a rejected password with Sign in again…, which asks again", async () => {
    renderAgent(makeAgent());
    hideSidebar();
    await failConnect("[thub-code:auth_failed] permission denied");
    const [options] = (await toastError()).mock.calls[0];
    // The row's words, by how the agent signs in (#10131).
    expect(options.reason).toBe(
      "Sign-in rejected: edge.example. The server rejected the sign-in. Check the user name and password."
    );
    expect(options.retry).toBeUndefined();
    expect(options.action?.label).toBe("Sign in again…");
    expect(options.link?.label).toBe("Show agent");
    vi.mocked(connectAgentWithCredentials).mockResolvedValueOnce(true);
    await act(async () => options.action!.onClick());
    expect(vi.mocked(connectAgentWithCredentials)).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: AGENT_ID }),
      expect.objectContaining({ reenter: true })
    );
  });

  it("toasts when the row is scrolled out of the list", async () => {
    const list = document.createElement("div");
    list.style.overflowY = "auto";
    document.body.appendChild(list);
    list.appendChild(container);
    list.getBoundingClientRect = () => new DOMRect(0, 0, 200, 300);
    renderAgent(makeAgent());
    q(`agent-header-${AGENT_ID}`)!.getBoundingClientRect = () => new DOMRect(0, 400, 200, 24);
    await failConnect("[thub-code:timeout] timed out");
    expect(await toastError()).toHaveBeenCalledOnce();
    list.remove();
  });

  it("raises no toast for a host without the agent: the row offers Set up agent", async () => {
    renderAgent(makeAgent());
    await failConnect("[thub-code:agent_missing] not found");
    expect(await toastError()).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(q(`agent-reason-step-setup-${AGENT_ID}`)).not.toBeNull();
  });

  it("the row's Show error still opens the full error", async () => {
    renderAgent(makeAgent());
    await failConnect("Broken pipe (os error 32)");
    expect(dialog()).toBeNull();
    act(() => q(`agent-reason-step-details-${AGENT_ID}`)!.click());
    expect(dialog()).not.toBeNull();
  });

  // #10131: a mistyped password is typed again from the row, in one step.
  it("a rejected password leads with Sign in again…, which asks again", async () => {
    renderAgent(makeAgent());
    await failConnect("[thub-code:auth_failed] permission denied");
    const steps = [...container.querySelectorAll("[data-testid^='agent-reason-step-']")].map((el) =>
      el.getAttribute("data-testid")
    );
    expect(steps[0]).toBe(`agent-reason-step-sign-in-again-${AGENT_ID}`);
    expect(q(`agent-reason-step-sign-in-again-${AGENT_ID}`)?.textContent).toBe("Sign in again…");
    vi.mocked(connectAgentWithCredentials).mockResolvedValueOnce(true);
    await act(async () => {
      q(`agent-reason-step-sign-in-again-${AGENT_ID}`)!.click();
    });
    expect(vi.mocked(connectAgentWithCredentials)).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: AGENT_ID }),
      expect.objectContaining({ reenter: true })
    );
  });
});
