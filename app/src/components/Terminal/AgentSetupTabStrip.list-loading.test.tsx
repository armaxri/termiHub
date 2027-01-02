/**
 * Connect on the "Agent installed" strip shows the agent's list as loading, not
 * "No connections yet", until the list arrives (#7483).
 *
 * The strip connects through the real `useConnectAgent` and the store. The mocked
 * backend connect does what the backend does: it folds "connected" into the
 * `agents` region first, then emits the `agent-state-change` event, so the region
 * already reads "connected" when the event handler runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AgentSetupTabStrip, agentSetupTabNotice } from "./AgentSetupTabStrip";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { agentListLoad, resetAgentListLoadsForTest } from "@/store/agentListLoad";
import { resetAgentConnectTransitionsForTest } from "@/store/agentConnectTransition";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";

const api = vi.hoisted(() => ({
  connectAgent: vi.fn(),
  listAgentSessions: vi.fn(),
  listAgentConnections: vi.fn(),
}));
vi.mock("@/services/api", () => ({
  connectAgent: api.connectAgent,
  listAgentSessions: api.listAgentSessions,
  listAgentConnections: api.listAgentConnections,
  storeCredential: vi.fn(() => Promise.resolve()),
  // An unencrypted key: the agent connects without a prompt (#10130).
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: vi.fn(() =>
    Promise.resolve({ usedStoredCredential: false, password: null })
  ),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/components/Sidebar/AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("@/utils/panelTree", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/panelTree")>()),
  findLeafByTab: () => ({ id: "panel-1" }),
}));

const AGENT_ID = "agent-strip-7483";
const TAB = "tab-setup-7483";

function agent(connectionState: RemoteAgentDefinition["connectionState"]): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Pi",
    config: { host: "pi.local", port: 22, username: "pi", authMethod: "key" },
    agentSettings: DEFAULT_AGENT_SETTINGS,
    isExpanded: true,
    connectionState,
  };
}

const def = (id: string): AgentDefinitionInfo => ({
  id,
  name: id,
  sessionType: "shell",
  config: {},
  persistent: false,
  folderId: null,
});

setupAgentsRegion();

describe("AgentSetupTabStrip Connect — list loading (#7483)", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let resolveList: (data: {
    connections: AgentDefinitionInfo[];
    folders: AgentFolderInfo[];
  }) => void;

  beforeEach(() => {
    resetAgentListLoadsForTest();
    resetAgentConnectTransitionsForTest();
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    useAppStore.setState({ closeTab: vi.fn() });
    seedAgentsRegion({ remoteAgents: [agent("disconnected")] });
    useAgentSetupStatus.setState({
      phases: { [AGENT_ID]: "installed" },
      tabs: {
        [TAB]: {
          agentId: AGENT_ID,
          agentName: "Pi",
          reportsExit: true,
          progress: { kind: "running" },
          dismissed: false,
        },
      },
    });
    api.listAgentSessions.mockResolvedValue([]);
    api.listAgentConnections.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      })
    );
    // The backend folds "connected" into the region, then emits the event.
    api.connectAgent.mockImplementation(async () => {
      seedAgentsRegion({ remoteAgents: [agent("connected")] });
      useAppStore.getState().setAgentConnectionState(AGENT_ID, "connected");
      return { capabilities: { connectionTypes: [], maxSessions: 5 } };
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetAgentListLoadsForTest();
  });

  function render() {
    const tab = useAgentSetupStatus.getState().tabs[TAB];
    const notice = agentSetupTabNotice(tab, { code: 0, reason: "clean" });
    act(() =>
      root.render(withTooltip(<AgentSetupTabStrip tabId={TAB} notice={notice!} exited isActive />))
    );
  }

  const connectBtn = () =>
    host.querySelector<HTMLElement>("[data-testid='agent-setup-tab-connect-btn']");

  it("marks the list loading and loads it, although the region read 'connected' first", async () => {
    render();
    await act(async () => connectBtn()!.click());

    expect(api.connectAgent).toHaveBeenCalled();
    expect(api.listAgentConnections).toHaveBeenCalledWith(AGENT_ID);
    expect(agentListLoad(AGENT_ID)).toBe("loading");
  });

  it("is loaded once the agent's saved connections reach the sidebar", async () => {
    render();
    await act(async () => connectBtn()!.click());
    expect(agentListLoad(AGENT_ID)).toBe("loading");

    await act(async () => {
      resolveList({ connections: [def("a")], folders: [] });
      seedAgentsRegion({ agentDefinitions: { [AGENT_ID]: [def("a")] } });
    });

    expect(agentListLoad(AGENT_ID)).toBe("loaded");
  });
});
