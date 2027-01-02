/**
 * A saved agent connection keeps its type (#9892): the Type select stays
 * locked in Edit agent connection, and its hint line says why in place, with a
 * "New connection on <agent>" link that opens a new connection editor on the
 * same agent. A new agent connection has no lock and no such line.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";
import type { ConnectionTypeInfo, RemoteAgentDefinition } from "@/types/connection";
import { AGENT_TYPE_LOCKED_REASON } from "./AgentTypeLockedNote";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);
const AGENT_ID = "agent-1";

function agentType(typeId: string, displayName: string): ConnectionTypeInfo {
  return {
    typeId,
    displayName,
    icon: typeId,
    schema: {
      groups: [
        {
          key: "general",
          label: "General",
          fields: [{ key: "note", label: "Note", fieldType: { type: "text" }, required: false }],
        },
      ],
    },
    capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: true },
  };
}

const AGENT: RemoteAgentDefinition = {
  id: AGENT_ID,
  name: "Jump Box",
  config: { host: "jump.example.com", port: 22, username: "user", authMethod: "password" },
  connectionState: "connected",
  isExpanded: true,
  agentSettings: DEFAULT_AGENT_SETTINGS,
  capabilities: {
    connectionTypes: [agentType("local", "Shell"), agentType("docker", "Docker")],
    maxSessions: 10,
    availableShells: ["bash"],
    availableSerialPorts: [],
    availableDockerImages: [],
  },
};

let AGENT_STATE: RemoteAgentDefinition["connectionState"] = "connected";
let container: HTMLDivElement;
let root: Root;

async function render(agentDefinitionId: string) {
  seedAgentsRegion({
    remoteAgents: [{ ...AGENT, connectionState: AGENT_STATE }],
    agentDefinitions: {
      [AGENT_ID]: [
        {
          id: "def-1",
          name: "Bench",
          sessionType: "local",
          config: {},
          persistent: false,
          folderId: "folder-9",
        },
      ],
    },
  });
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId={`tab-agent-${agentDefinitionId}`}
          meta={{ connectionId: AGENT_ID, folderId: null, agentDefinitionId }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const typeSelect = () => q("connection-editor-type-select")!;
const note = () => q("connection-editor-agent-type-locked");

setupAgentsRegion();

describe("ConnectionEditor — a saved agent connection keeps its type (#9892)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    AGENT_STATE = "connected";
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      credentialStoreStatus: { mode: "none", status: "unlocked" },
      connectionTypes: [],
    });
    mockedInvoke.mockImplementation(() => Promise.resolve(false));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("locks the Type of a saved agent connection and names the reason in place", async () => {
    await render("def-1");
    expect(
      typeSelect().hasAttribute("disabled") || typeSelect().dataset.disabled !== undefined
    ).toBe(true);
    expect(note()?.textContent).toContain(AGENT_TYPE_LOCKED_REASON);
    expect(AGENT_TYPE_LOCKED_REASON).toBe("A saved connection keeps its type.");
  });

  it("points the locked select's aria-describedby at the reason", async () => {
    await render("def-1");
    const ids = (typeSelect().getAttribute("aria-describedby") ?? "").split(/\s+/);
    const described = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => !!el);
    expect(described.some((el) => el.textContent?.includes(AGENT_TYPE_LOCKED_REASON))).toBe(true);
  });

  it("offers New connection on <agent>, opening a new editor on the same agent and folder", async () => {
    const openAgentDefinitionEditorTab = vi.fn();
    useAppStore.setState({ openAgentDefinitionEditorTab });
    await render("def-1");
    const link = q("connection-editor-agent-type-locked-new") as HTMLButtonElement;
    expect(link.textContent).toBe("New connection on Jump Box");
    act(() => link.click());
    expect(openAgentDefinitionEditorTab).toHaveBeenCalledWith(AGENT_ID, "new", "folder-9");
  });

  it("names the agent in a Run on row of a new agent connection (#10234)", async () => {
    await render("new");
    const field = q("connection-editor-run-on-field");
    expect(field?.textContent).toContain("Run on");
    expect(q("connection-editor-run-on")?.textContent).toContain("Agent · Jump Box");
  });

  it("names the agent in the Run on row of a saved agent connection (#10234)", async () => {
    await render("def-1");
    expect(q("connection-editor-run-on")?.textContent).toContain("Agent · Jump Box");
  });

  it("says on the Run on row when the agent is offline (#10234)", async () => {
    AGENT_STATE = "disconnected";
    await render("new");
    expect(q("connection-editor-run-on-field")?.textContent).toContain("Jump Box is offline.");
  });

  it("leaves a new agent connection's Type unlocked, with no lock note", async () => {
    await render("new");
    expect(note()).toBeNull();
    expect(typeSelect().hasAttribute("disabled")).toBe(false);
  });
});
