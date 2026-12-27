/**
 * An agent's Docker sessions switch (#9472): while it is off, Docker leaves the
 * Type list of the agent's new connections and the Type field says why, with
 * Edit agent to open the agent's settings.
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
import type { AgentSettings, ConnectionTypeInfo, RemoteAgentDefinition } from "@/types/connection";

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

const TYPES = [agentType("local", "Shell"), agentType("docker", "Docker")];

function makeAgent(agentSettings: AgentSettings): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Jump Box",
    config: { host: "jump.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings,
    capabilities: {
      connectionTypes: TYPES,
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
  };
}

let container: HTMLDivElement;
let root: Root;

async function render(agentSettings: AgentSettings) {
  seedAgentsRegion({ remoteAgents: [makeAgent(agentSettings)] });
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-agent-new"
          meta={{ connectionId: AGENT_ID, folderId: null, agentDefinitionId: "new" }}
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

/** Open the Radix type-select and return its option values. */
function typeOptions(): (string | null)[] {
  const trigger = document.querySelector(
    '[data-testid="connection-editor-type-select"]'
  ) as HTMLElement;
  for (let i = 0; i < 3 && document.querySelectorAll(".ui-select__item").length === 0; i++) {
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
  }
  return Array.from(document.querySelectorAll<HTMLElement>(".ui-select__item")).map((o) =>
    o.getAttribute("data-value")
  );
}

const note = () => container.querySelector('[data-testid="connection-editor-agent-docker-off"]');

setupAgentsRegion();

describe("ConnectionEditor — an agent's Docker sessions switch (#9472)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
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

  it("offers Docker while the switch is on, with no note", async () => {
    await render(DEFAULT_AGENT_SETTINGS);
    expect(note()).toBeNull();
    expect(typeOptions()).toContain("docker");
  });

  it("leaves Docker out while the switch is off and says why, with Edit agent", async () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    await render({ ...DEFAULT_AGENT_SETTINGS, enableDocker: false });

    expect(note()?.textContent).toContain("Docker: Turned off in this agent's settings.");
    const edit = container.querySelector(
      '[data-testid="connection-editor-agent-docker-off-edit"]'
    ) as HTMLButtonElement;
    expect(edit.textContent).toBe("Edit agent");
    act(() => edit.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith(AGENT_ID);

    const options = typeOptions();
    expect(options).toContain("local");
    expect(options).not.toContain("docker");
  });
});
