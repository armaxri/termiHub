/**
 * One action, one name, one glyph (#8257): for every state of an agent
 * header, the row's hover action and the menu's item for the same deed come
 * from `AGENT_ROW_ACTIONS`, so a failed agent's row and menu both say
 * "Reconnect" with the refresh glyph.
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
  listAgentHosts: vi.fn(() => Promise.resolve([])),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
// The version an agent is checked against (#1347): "0.1.0" agents need an update.
vi.mock("@/hooks/useDesktopVersion", () => ({ useDesktopVersion: () => "1.0.0" }));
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
vi.mock("@/components/AgentUpdateBanner", () => ({
  useAgentUpdateStrip: () => ({ element: null, text: undefined, steps: [], onStep: () => {} }),
  useAgentUpdateMarker: () => null,
}));

// The header's action buttons wrap their icons in the Radix-backed Tooltip, which
// needs a TooltipProvider. Stub it to a passthrough so isolated renders don't
// require the app-root provider.
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  const { cloneElement } = await import("react");
  // The tooltip's text lands on its trigger as `data-tooltip`, so a test can read it.
  const Tooltip = ({
    content,
    children,
  }: {
    content: React.ReactNode;
    children: React.ReactElement;
  }) =>
    cloneElement(children as React.ReactElement<Record<string, unknown>>, {
      "data-tooltip": String(content),
    });
  return { ...actual, Tooltip };
});

// --- helpers -----------------------------------------------------------------

const AGENT_ID = "agent-header-test";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Production Box",
    config: {
      host: "host.example.com",
      port: 22,
      username: "user",
      authMethod: "password",
      password: "secret",
    },
    connectionState: "connected",
    isExpanded: true,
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

const NOT_INSTALLED = "[thub-code:agent_missing] termihub-agent: not found";

function byTestId(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

/** The row's hover action: its name and the lucide class of its glyph. */
function hoverAction(): { name: string; glyph: string } | null {
  const header = byTestId(`agent-header-${AGENT_ID}`)!;
  const button = header.querySelector<HTMLElement>(
    ":scope > button.ui-row-actions:not([aria-haspopup])"
  );
  if (!button || button.getAttribute("aria-label")?.startsWith("More actions")) return null;
  return { name: button.getAttribute("aria-label") ?? "", glyph: glyphOf(button) };
}

function glyphOf(el: Element): string {
  const svg = el.querySelector("svg");
  return (
    [...(svg?.classList ?? [])].find((c) => c.startsWith("lucide-") && c !== "lucide-icon") ?? ""
  );
}

/** The context menu's first item: its words and glyph. */
async function firstMenuItem(): Promise<{ name: string; glyph: string }> {
  const header = byTestId(`agent-header-${AGENT_ID}`)!;
  await act(async () => {
    header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  return { name: item.textContent?.trim() ?? "", glyph: glyphOf(item) };
}

setupAgentsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useAgentSetupStatus.setState(useAgentSetupStatus.getInitialState(), true);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("an agent's row action and its menu item are one action (#8257)", () => {
  it.each([
    ["connecting", { connectionState: "connecting" as const }, "Abort", "lucide-stop"],
    [
      "reconnecting",
      { connectionState: "reconnecting" as const },
      "Stop reconnecting",
      "lucide-stop",
    ],
    [
      "failed",
      { connectionState: "disconnected" as const, lastError: "boom" },
      "Reconnect",
      "lucide-refresh-cw",
    ],
    ["offline", { connectionState: "disconnected" as const }, "Connect", "lucide-play"],
    ["connected", { connectionState: "connected" as const }, "New connection", "lucide-plus"],
  ])(
    "%s: the hover action and the first menu item say and draw the same",
    async (_state, overrides, name, glyph) => {
      renderAgent(makeAgent(overrides));
      const action = hoverAction();
      expect(action?.name).toBe(name);
      const item = await firstMenuItem();
      // The connected menu leads with Disconnect; its New connection is the row's "+".
      if (overrides.connectionState === "connected") {
        const newConnection = byTestId("context-agent-new-connection")!;
        expect(newConnection.textContent?.trim()).toBe(action?.name);
        expect(glyphOf(newConnection)).toBe(action?.glyph);
        return;
      }
      expect(item).toEqual(action);
      expect(action?.glyph).not.toBe("");
      expect(action?.glyph).toBe(glyph);
    }
  );

  it("a failed agent's menu says Reconnect, never Connect", async () => {
    renderAgent(makeAgent({ connectionState: "disconnected", lastError: "boom" }));
    const item = await firstMenuItem();
    expect(item.name).toBe("Reconnect");
    expect(byTestId("context-agent-connect")?.textContent?.trim()).toBe("Reconnect");
    // The last error stays on the hover action's tooltip only.
    expect(byTestId(`agent-reconnect-${AGENT_ID}`)?.getAttribute("data-tooltip")).toBe(
      "Reconnect — boom"
    );
  });

  it("a host without an agent lists Set up agent… first", async () => {
    renderAgent(makeAgent({ connectionState: "disconnected", lastError: NOT_INSTALLED }));
    const item = await firstMenuItem();
    expect(item.name).toBe("Set up agent…");
    const action = hoverAction();
    // The reason line may offer Set up itself; when the row does, it says the same.
    if (action) expect(action).toEqual(item);
  });

  describe("an agent that needs an update before it works (#8268)", () => {
    const required = () =>
      makeAgent({
        capabilities: { agentVersion: "0.1.0" } as RemoteAgentDefinition["capabilities"],
      });

    it("offers Update agent… on the row and first in its menu, with the same glyph", async () => {
      renderAgent(required());
      const action = hoverAction();
      expect(action).toEqual({ name: "Update agent…", glyph: "lucide-circle-arrow-up" });
      const button = byTestId(`agent-update-required-${AGENT_ID}`)!;
      expect(button.getAttribute("data-tooltip")).toBe(
        "Update agent… — this agent does not work with this termiHub until it is updated"
      );
      expect(byTestId(`agent-new-connection-${AGENT_ID}`)).toBeNull();
      const item = await firstMenuItem();
      expect(item).toEqual(action);
      expect(byTestId("context-agent-update")?.textContent?.trim()).toBe("Update agent…");
      // Listed once, first.
      expect(document.querySelectorAll('[data-testid="context-agent-update"]')).toHaveLength(1);
    });

    it("waits its new sessions and connections for the update, and says why", async () => {
      renderAgent(required());
      await firstMenuItem();
      for (const id of ["context-agent-new-shell", "context-agent-new-connection"]) {
        const item = byTestId(id)!;
        expect(item.getAttribute("data-disabled")).not.toBeNull();
        expect(item.textContent).toContain("Update the agent first");
        // The glyph sits in the icon column, before the label and its reason line (#8273).
        const first = item.firstElementChild!;
        expect(first.tagName.toLowerCase()).toBe("svg");
        expect(item.querySelector(".ui-menu__text svg")).toBeNull();
        expect(item.querySelector(".ui-menu__description")?.textContent).toBe(
          "Update the agent first"
        );
      }
    });

    it("its empty list offers no New connection, and says to update first (#8273)", () => {
      renderAgent(required());
      const hint = byTestId(`agent-empty-${AGENT_ID}`)!;
      expect(hint.textContent).toBe("No connections yet. Update the agent first.");
      expect(byTestId(`agent-empty-new-connection-${AGENT_ID}`)).toBeNull();
    });

    it("an agent that works keeps its empty list's New connection", () => {
      renderAgent(makeAgent());
      expect(byTestId(`agent-empty-new-connection-${AGENT_ID}`)).not.toBeNull();
    });

    it("shows a reason line with Update agent as its step", () => {
      renderAgent(required());
      const reason = byTestId(`agent-reason-${AGENT_ID}`)!;
      expect(reason.textContent).toContain(
        "The agent on host.example.com does not work with this termiHub."
      );
      expect(reason.getAttribute("data-state")).toBe("error");
      expect(byTestId(`agent-reason-step-update-${AGENT_ID}`)?.textContent).toBe("Update agent");
    });

    it("keeps New connection and Update agent… in place for an offered update", async () => {
      renderAgent(
        makeAgent({
          capabilities: { agentVersion: "1.0.0" } as RemoteAgentDefinition["capabilities"],
        })
      );
      expect(hoverAction()?.name).toBe("New connection");
      expect(byTestId(`agent-reason-${AGENT_ID}`)).toBeNull();
    });
  });
});
