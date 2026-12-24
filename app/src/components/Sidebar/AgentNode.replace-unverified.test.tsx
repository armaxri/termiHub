/**
 * An Unverified agent can be replaced with a verified one from its row
 * (#7880): its context menu and "…" menu offer "Replace with verified agent…",
 * connected or not, which opens setup in replace mode preset to the verified
 * GitHub download. The badge says how to fix it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";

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
  disconnectAgent: vi.fn(() => Promise.resolve()),
  shutdownAgent: vi.fn(() => Promise.resolve(0)),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

// Passthrough Tooltip so the isolated render needs no app-root TooltipProvider.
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
      success: vi.fn(),
      error: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
      promise: vi.fn(),
    },
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
const setupDialogProps = vi.fn();
vi.mock("./AgentSetupDialog", () => ({
  AgentSetupDialog: (props: Record<string, unknown>) => {
    setupDialogProps(props);
    return null;
  },
}));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));

const AGENT_ID = "agent-replace-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Test Agent",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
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
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The props the setup dialog got last. */
const lastSetupProps = () =>
  setupDialogProps.mock.calls[setupDialogProps.mock.calls.length - 1][0] as {
    open: boolean;
    mode?: string;
    presetSource?: string;
  };

setupAgentsRegion();

describe("AgentNode — Replace with verified agent… (#7880)", () => {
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

  function render(agent: RemoteAgentDefinition): void {
    seedAgentsRegion({ remoteAgents: [agent], agentDefinitions: { [AGENT_ID]: [] } });
    act(() => {
      root.render(React.createElement(AgentNode, { agent, filterQuery: "" }));
    });
  }

  async function openContextMenu(): Promise<void> {
    const header = byTestId(`agent-header-${AGENT_ID}`);
    expect(header).not.toBeNull();
    act(() => {
      header!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flush();
  }

  async function openMoreMenu(): Promise<void> {
    const trigger = byTestId(`agent-more-${AGENT_ID}`)!;
    expect(trigger).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
  }

  for (const connectionState of ["connected", "disconnected"] as const) {
    it(`the context menu offers it on an unverified ${connectionState} agent`, async () => {
      render(makeAgent({ unverifiedInstall: true, connectionState }));
      await openContextMenu();
      const item = byTestId("context-agent-replace-unverified");
      expect(item?.textContent).toContain("Replace with verified agent…");

      act(() => item!.click());
      await flush();
      expect(lastSetupProps()).toMatchObject({
        open: true,
        mode: "replace",
        presetSource: "github",
      });
    });

    it(`the context menu does not offer it on a verified ${connectionState} agent`, async () => {
      render(makeAgent({ connectionState }));
      await openContextMenu();
      expect(byTestId(`agent-header-${AGENT_ID}`)).not.toBeNull();
      expect(byTestId("context-agent-replace-unverified")).toBeNull();
    });
  }

  it("the … menu of a connected unverified agent offers it", async () => {
    render(makeAgent({ unverifiedInstall: true }));
    await openMoreMenu();
    const item = byTestId(`agent-replace-unverified-${AGENT_ID}`);
    expect(item?.textContent).toContain("Replace with verified agent…");

    act(() => item!.click());
    await flush();
    expect(lastSetupProps()).toMatchObject({ open: true, mode: "replace", presetSource: "github" });
  });

  // The fix for the row's warning leads its menu, then a separator (#8468),
  // as Update agent… leads an agent that needs it (#8268).
  it("a connected unverified agent's menus lead with it, then a separator", async () => {
    render(makeAgent({ unverifiedInstall: true }));
    for (const open of [openContextMenu, openMoreMenu]) {
      await open();
      const menu = document.querySelector('[role="menu"]')!;
      const entries = [...menu.children].filter(
        (el) => el.getAttribute("role") === "menuitem" || el.getAttribute("role") === "separator"
      );
      expect(entries[0].textContent).toContain("Replace with verified agent…");
      expect(entries[1].getAttribute("role")).toBe("separator");
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await flush();
    }
  });

  it("the … menu of a verified agent does not offer it", async () => {
    render(makeAgent());
    await openMoreMenu();
    expect(byTestId(`agent-more-menu-${AGENT_ID}`)).not.toBeNull();
    expect(byTestId(`agent-replace-unverified-${AGENT_ID}`)).toBeNull();
  });

  it("Set up agent… still opens the plain setup with no preset", async () => {
    render(makeAgent({ unverifiedInstall: true, connectionState: "disconnected" }));
    await openContextMenu();
    act(() => byTestId("context-agent-setup")!.click());
    await flush();
    const props = lastSetupProps();
    expect(props).toMatchObject({ open: true, mode: "setup" });
    expect(props.presetSource).toBeUndefined();
  });

  it("the row's one mark says how to fix it (#8251)", () => {
    render(makeAgent({ unverifiedInstall: true }));
    const mark = byTestId(`agent-state-${AGENT_ID}`)!;
    expect(mark.getAttribute("data-mark")).toBe("warning");
    expect(mark.getAttribute("aria-label")).toBe(
      "Unverified: installed from a file termiHub could not check. " +
        "Replace it with a verified agent from the row menu."
    );
  });
});
