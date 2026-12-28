/**
 * A connection saved on a remote agent follows the saved connection's rule
 * (#9224): with an open tab its row says where, Enter goes there and Alt+Enter
 * opens another session; the tab is listed once, as the connection's row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { withTooltip } from "@/test/tooltip";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { getActiveTabGroupId } from "@/store/layoutSelectors";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { seedLayoutState } from "@/test/layoutState";
import { terminalTab } from "@/test/openTabsLayout";
import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

const { openAgentConnectionSpy } = vi.hoisted(() => ({
  openAgentConnectionSpy: vi.fn((_ref: unknown, _connect: unknown) => Promise.resolve()),
}));
vi.mock("@/utils/openAgentConnection", () => ({
  openAgentConnection: openAgentConnectionSpy,
}));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init })
    );
  });
}

function optionKeys(): (string | undefined)[] {
  return Array.from(document.querySelectorAll('[role="option"]'), (el) =>
    el.getAttribute("data-testid")?.replace("command-palette-item-", "")
  );
}

function remoteAgent(id: string): RemoteAgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    config: { host: "h", port: 22, username: "u", authMethod: "key" },
    agentSettings: {},
    isExpanded: false,
    connectionState: "connected",
  } as RemoteAgentDefinition;
}

function agentDef(id: string, name: string): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent: false, folderId: null };
}

/** A remote session tab of definition `definitionId` on agent `agentId`. */
function agentTab(id: string, title: string, panelId: string, definitionId: string): TerminalTab {
  return {
    ...terminalTab(id, title, panelId),
    connectionType: "remote-session",
    config: {
      type: "remote-session",
      config: { agentId: "lab", sessionType: "shell", title, definitionId },
    },
  };
}

/**
 * Group "Main" (active) holds a local shell; hidden group "Lab" holds a
 * session of "Build shell", saved on agent "lab".
 */
function seedLayout(): void {
  const mainRoot: PanelNode = {
    type: "leaf",
    id: "p-main",
    tabs: [{ ...terminalTab("local", "Local shell", "p-main"), isActive: true }],
    activeTabId: "local",
  };
  const labRoot: PanelNode = {
    type: "leaf",
    id: "p-lab",
    tabs: [{ ...agentTab("build", "Build shell", "p-lab", "d1"), isActive: true }],
    activeTabId: "build",
  };
  const tabGroups: TabGroup[] = [
    { id: "g-main", name: "Main", rootPanel: mainRoot, activePanelId: "p-main" },
    { id: "g-lab", name: "Lab", rootPanel: labRoot, activePanelId: "p-lab" },
  ];
  seedLayoutState({
    tabGroups,
    activeTabGroupId: "g-main",
    rootPanel: mainRoot,
    activePanelId: "p-main",
  });
}

async function render() {
  seedSettings({
    version: "1",
    externalConnectionFiles: [],
    powerMonitoringEnabled: false,
    fileBrowserEnabled: false,
    experimentalFeaturesEnabled: true,
  });
  seedAgentsRegion({
    remoteAgents: [remoteAgent("lab")],
    agentDefinitions: { lab: [agentDef("d1", "Build shell"), agentDef("d2", "Bench shell")] },
  });
  await act(async () => root.render(withTooltip(React.createElement(CommandPalette))));
  await flushAsync();
}

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  clearPaletteRecents();
  useAppStore.setState({ ...useAppStore.getInitialState(), commandPaletteOpen: true });
  seedLayout();
  seedConnectionsRegion({ connections: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
// After the unmount above, so resetting these regions re-renders nothing.
setupAgentsRegion();
setupSettingsRegion();

describe("CommandPalette — an agent connection with an open tab (#9224)", () => {
  it("is listed once, as its connection's row, saying where and what Alt+Enter does", async () => {
    await render();
    typeInto("Build shell");
    const keys = optionKeys();
    expect(keys).toContain("agent-connection:lab:d1");
    expect(keys).not.toContain("tab:build");
    const row = q("command-palette-item-agent-connection:lab:d1")!;
    expect(row.textContent).toContain("Go to open tab · Lab");
    expect(row.textContent).toContain("On Agent lab");
    expect(row.textContent).toContain("Alt+Enter: new session");
  });

  it("Enter goes to its open tab without opening another session", async () => {
    await render();
    typeInto("Build shell");
    expect(optionKeys()[0]).toBe("agent-connection:lab:d1");
    press("Enter");
    await flushAsync();
    expect(getActiveTabGroupId()).toBe("g-lab");
    expect(getActiveTab(useAppStore.getState())?.id).toBe("build");
    expect(openAgentConnectionSpy).not.toHaveBeenCalled();
  });

  it("Alt+Enter opens another session on its agent", async () => {
    await render();
    typeInto("Build shell");
    press("Enter", { altKey: true });
    await flushAsync();
    expect(openAgentConnectionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({ id: "lab" }),
        definitionId: "d1",
      }),
      expect.any(Function)
    );
    expect(getActiveTabGroupId()).toBe("g-main");
  });

  it("one with no open tab opens a session on Enter and does nothing on Alt+Enter", async () => {
    await render();
    typeInto("Bench shell");
    expect(optionKeys()[0]).toBe("agent-connection:lab:d2");
    expect(q("command-palette-item-agent-connection:lab:d2")!.textContent).not.toContain(
      "Alt+Enter"
    );
    press("Enter", { altKey: true });
    await flushAsync();
    expect(openAgentConnectionSpy).not.toHaveBeenCalled();
    press("Enter");
    await flushAsync();
    expect(openAgentConnectionSpy).toHaveBeenCalledWith(
      expect.objectContaining({ definitionId: "d2" }),
      expect.any(Function)
    );
  });
});
