/**
 * The palette's "Toggle favorite…" (#7230): a sub-picker of the saved
 * connections, starred ones first, that stars or unstars the picked one. It
 * also lists the connections saved on remote agents, with the agent's name
 * (#7237), including a starred one kept while its agent is offline.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withTooltip } from "@/test/tooltip";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import type { ConnectionTypeInfo } from "@/services/api";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { AGENT_CONNECTED_ITEMS } from "@/components/Sidebar/AgentNode/agentRowAction";
import { CommandPalette } from "./CommandPalette";
import { clearPaletteRecents } from "./paletteRecents";

const { connectSpy } = vi.hoisted(() => ({
  connectSpy: vi.fn((_connection: unknown) =>
    Promise.resolve({ status: "opened" as const, tabId: "tab-new", sessionId: null })
  ),
}));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: connectSpy }),
}));

function conn(id: string, name: string, kind: string, favorite?: boolean): SavedConnection {
  return {
    id,
    name,
    folderId: null,
    config: { type: kind, config: { host: `${id}.example.com`, authMethod: "agent" } },
    ...(favorite ? { favorite } : {}),
  };
}

function type(typeId: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId.toUpperCase(),
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as unknown as ConnectionTypeInfo;
}

let container: HTMLDivElement;
let root: Root;
const updateConnection = vi.fn((_c: SavedConnection) => Promise.resolve("id"));

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function typeInto(value: string) {
  const input = q("command-palette-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function enter() {
  act(() => {
    q("command-palette-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
}

async function render(connections: SavedConnection[]) {
  seedConnectionsRegion({ connections });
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
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    commandPaletteOpen: true,
    updateConnection,
    connectionTypes: [type("ssh", true), type("serial", false)],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
// After the unmount above, so resetting these regions re-renders nothing.
setupAgentsRegion();
setupSettingsRegion();

describe("CommandPalette — Toggle favorite… (#7230)", () => {
  it("lists the saved connections, starred first, with what picking does", async () => {
    await render([conn("web", "Web server", "ssh"), conn("db", "Database", "ssh", true)]);
    typeInto("toggle favorite");
    enter();
    // Picking a root entry remembers it in the settings: let that land.
    await flushAsync();
    expect(q("command-palette-picker")?.textContent).toContain("Toggle favorite…");
    const items = [...document.querySelectorAll('[data-testid^="command-palette-item-favorite:"]')];
    expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
      "command-palette-item-favorite:db",
      "command-palette-item-favorite:web",
    ]);
    expect(items[0].textContent).toContain("Remove from favorites");
    expect(items[1].textContent).toContain("Add to favorites");
  });

  it("is found as favourite and star too", async () => {
    await render([conn("web", "Web server", "ssh")]);
    typeInto("favourite");
    expect(q("command-palette-item-command:toggle-favorite")).not.toBeNull();
    typeInto("star");
    expect(q("command-palette-item-command:toggle-favorite")).not.toBeNull();
  });

  it("picking a connection stars it and closes the palette", async () => {
    await render([conn("web", "Web server", "ssh")]);
    typeInto("toggle favorite");
    enter();
    // Picking a root entry remembers it in the settings: let that land.
    await flushAsync();
    enter();
    await flushAsync();
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: "web", favorite: true })
    );
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("is unavailable without a saved connection", async () => {
    await render([]);
    typeInto("toggle favorite");
    const item = q("command-palette-item-command:toggle-favorite");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    expect(q("command-palette-reason-command:toggle-favorite")?.textContent).toBe(
      "Blocked · No saved connections"
    );
  });
});

function remoteAgent(
  id: string,
  connectionState: RemoteAgentDefinition["connectionState"],
  extra: Partial<RemoteAgentDefinition> = {}
): RemoteAgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    config: { host: "h", port: 22, username: "u", authMethod: "key" },
    agentSettings: {},
    isExpanded: false,
    connectionState,
    ...extra,
  } as RemoteAgentDefinition;
}

function agentDef(id: string, name: string): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent: false, folderId: null };
}

describe("CommandPalette — Toggle favorite… on agent connections (#7237)", () => {
  const updateRemoteAgent = vi.fn();

  async function renderWithAgents() {
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: true,
    });
    useAppStore.setState({ updateRemoteAgent });
    seedAgentsRegion({
      remoteAgents: [
        remoteAgent("lab", "connected", { favoriteConnections: ["d2"] }),
        remoteAgent("box", "disconnected", {
          favoriteConnections: ["d9"],
          favoriteConnectionDetails: { d9: { name: "Serial bench", sessionType: "serial" } },
        }),
      ],
      agentDefinitions: { lab: [agentDef("d1", "Bench shell"), agentDef("d2", "Build shell")] },
    });
    await render([conn("web", "Web server", "ssh")]);
    typeInto("toggle favorite");
    enter();
    // Picking a root entry remembers it in the settings: let that land.
    await flushAsync();
  }

  it("lists agent connections with the agent's name, starred first", async () => {
    await renderWithAgents();
    const items = [...document.querySelectorAll('[data-testid^="command-palette-item-favorite:"]')];
    expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
      "command-palette-item-favorite:agent:lab:d2",
      "command-palette-item-favorite:agent:box:d9",
      "command-palette-item-favorite:web",
      "command-palette-item-favorite:agent:lab:d1",
    ]);
    expect(items[0].textContent).toContain("Build shell");
    expect(items[0].textContent).toContain("Remove from favorites · On Agent lab");
    // Kept while its agent is offline, so it can be unstarred there too.
    expect(items[1].textContent).toContain("Serial bench");
    expect(items[1].textContent).toContain("On Agent box");
    expect(items[3].textContent).toContain("Add to favorites · On Agent lab");
  });

  it("is found by the agent's name", async () => {
    await renderWithAgents();
    typeInto("agent box");
    const items = [...document.querySelectorAll('[data-testid^="command-palette-item-favorite:"]')];
    expect(items[0]?.getAttribute("data-testid")).toBe(
      "command-palette-item-favorite:agent:box:d9"
    );
  });

  it("stars an agent connection, keeping its look", async () => {
    await renderWithAgents();
    typeInto("bench shell");
    enter();
    await flushAsync();
    expect(updateRemoteAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "lab",
        favoriteConnections: ["d2", "d1"],
        favoriteConnectionDetails: { d1: { name: "Bench shell", sessionType: "shell" } },
      })
    );
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  it("unstars an offline agent's connection", async () => {
    await renderWithAgents();
    typeInto("serial bench");
    enter();
    await flushAsync();
    expect(updateRemoteAgent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "box", favoriteConnections: [], favoriteConnectionDetails: {} })
    );
  });

  it("leaves agent connections out while experimental features are off", async () => {
    seedAgentsRegion({
      remoteAgents: [remoteAgent("lab", "connected")],
      agentDefinitions: { lab: [agentDef("d1", "Bench shell")] },
    });
    await render([conn("web", "Web server", "ssh")]);
    typeInto("toggle favorite");
    enter();
    // Picking a root entry remembers it in the settings: let that land.
    await flushAsync();
    expect(q("command-palette-item-favorite:agent:lab:d1")).toBeNull();
  });
});

describe("CommandPalette — a connected agent's commands (#8562)", () => {
  it("say what Disconnect does on hover and to a screen reader, not on its row (#9091)", async () => {
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: true,
    });
    seedAgentsRegion({ remoteAgents: [remoteAgent("lab", "connected")], agentDefinitions: {} });
    await render([]);
    typeInto("Agent lab");
    const key = "command:disconnect-agent-lab";
    // The agent's name leads, its action at the end (#8737).
    expect(q(`command-palette-item-${key}`)?.textContent).toContain("Agent lab");
    expect(q(`command-palette-item-${key}`)?.textContent).toContain("Disconnect");
    // It can run, so it has no reason slot: its description is not a reason.
    expect(q(`command-palette-reason-${key}`)).toBeNull();
    const row = q(`command-palette-item-${key}`)!;
    expect(row.querySelector(".command-palette__label")?.textContent).toBe("Agent lab");
    const describedBy = row.getAttribute("aria-describedby");
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      AGENT_CONNECTED_ITEMS.disconnect.description
    );
  });
});
