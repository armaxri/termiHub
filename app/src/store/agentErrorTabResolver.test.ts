/**
 * #9386: an agent's placeholder tabs turn into live sessions whenever the agent
 * is connected, from any path — the sidebar row's Reconnect, an automatic
 * reconnect, or a definition that appears on a connected agent — not only from
 * the tab's own button. The store wires the resolver at init.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({ version: "1", externalConnectionFiles: [], powerMonitoringEnabled: true })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() } };
});

import type { ConnectionConfig, PanelNode, TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "@/utils/panelTree";
import { useAppStore } from "./appStore";
import { extractTabContent } from "./layoutHelpers";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { __emitAgentsViewForTest, EMPTY_AGENTS_VIEW, type AgentsView } from "./agentsBridge";

function agentErrorTab(id: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: "Def (error)",
    connectionType: "remote-session",
    contentType: "agent-error",
    config: {} as ConnectionConfig,
    panelId: "a",
    isActive: true,
    agentErrorMeta: {
      agentId: "ag1",
      agentName: "Agent 1",
      definitionId: "def1",
      definitionName: "Def",
      error: "agent offline",
      initialCommand: "echo hi",
    },
  } as TerminalTab;
}

/** Install a single-group layout holding one agent-error tab, with the map
 * populated exactly as workspace restore now does (#2539). */
function seedAgentErrorLayout(): void {
  const tab = agentErrorTab("ae1");
  const root: PanelNode = { type: "leaf", id: "a", tabs: [tab], activeTabId: "ae1" };
  useAppStore.setState(useAppStore.getInitialState());
  seedLayoutState({
    rootPanel: root,
    activePanelId: "a",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: root, activePanelId: "a" }],
    activeTabGroupId: "g1",
    tabContent: { ae1: extractTabContent(tab) },
  });
}

const DEF = {
  id: "def1",
  name: "Def",
  sessionType: "local",
  config: { shell: "zsh" },
  persistent: false,
  folderId: null,
};

function view(connectionState: string, defs: (typeof DEF)[]): AgentsView {
  return {
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [
      {
        id: "ag1",
        name: "Agent 1",
        config: { host: "h", port: 22, username: "u", authMethod: "key" },
        connectionState,
      } as never,
    ],
    agentDefinitions: { ag1: defs as never },
  };
}

function firstTab(): TerminalTab {
  return getAllLeaves(layoutState().rootPanel)[0].tabs[0];
}

describe("agent placeholder tabs resolve when the agent connects (#9386)", () => {
  let version = 0;
  beforeEach(() => {
    __emitAgentsViewForTest(EMPTY_AGENTS_VIEW, ++version);
    seedAgentErrorLayout();
  });

  it("a sidebar reconnect turns the placeholder into a live session", () => {
    __emitAgentsViewForTest(view("disconnected", [DEF]), ++version);
    expect(firstTab().contentType).toBe("agent-error");
    // The agent's row connected it: nothing calls resolveAgentErrorTabs.
    __emitAgentsViewForTest(view("connected", [DEF]), ++version);
    const tab = firstTab();
    expect(tab.id).toBe("ae1");
    expect(tab.contentType).toBe("terminal");
    expect(tab.initialCommand).toBe("echo hi");
    expect(useAppStore.getState().tabContent["ae1"].contentType).toBe("terminal");
  });

  it("a definition that appears on a connected agent resolves the tab", () => {
    __emitAgentsViewForTest(view("connected", []), ++version);
    expect(firstTab().contentType).toBe("agent-error");
    __emitAgentsViewForTest(view("connected", [DEF]), ++version);
    expect(firstTab().contentType).toBe("terminal");
  });

  it("leaves the layout untouched while there is nothing to convert", () => {
    const before = layoutState().rootPanel;
    __emitAgentsViewForTest(view("connected", []), ++version);
    expect(layoutState().rootPanel).toBe(before);
  });
});
