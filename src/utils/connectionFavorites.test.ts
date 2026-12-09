/** Favorite connections (#7230): which rows the Favorites group lists, and the toggles. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

const view = vi.hoisted(() => ({
  connections: [] as SavedConnection[],
  remoteAgents: [] as RemoteAgentDefinition[],
}));
const store = vi.hoisted(() => ({
  updateConnection: vi.fn(() => Promise.resolve("id")),
  updateRemoteAgent: vi.fn(),
}));
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: view.connections, folders: [] }),
}));
vi.mock("@/store/agentsBridge", () => ({
  currentAgentsView: () => ({ remoteAgents: view.remoteAgents }),
}));
vi.mock("@/store/appStore", () => ({ useAppStore: { getState: () => store } }));

import {
  favoriteEntries,
  favoriteToggleLabel,
  isAgentDefinitionFavorite,
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
} from "./connectionFavorites";

function conn(id: string, favorite?: boolean): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "local", config: {} } as SavedConnection["config"],
    ...(favorite === undefined ? {} : { favorite }),
  };
}

function agent(id: string, favoriteConnections?: string[]): RemoteAgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    config: { host: "h", port: 22, username: "u", authMethod: "key" },
    agentSettings: {},
    isExpanded: false,
    connectionState: "connected",
    favoriteConnections,
  } as RemoteAgentDefinition;
}

function def(id: string): AgentDefinitionInfo {
  return {
    id,
    name: `def ${id}`,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
  };
}

describe("favoriteEntries", () => {
  it("lists starred saved connections in tree order, then agents' starred definitions", () => {
    const entries = favoriteEntries(
      [conn("a", true), conn("b"), conn("c", true), conn("d", false)],
      [agent("x", ["d2", "d1"]), agent("y")],
      { x: [def("d1"), def("d2"), def("d3")] }
    );
    expect(entries.map((e) => e.key)).toEqual(["saved:a", "saved:c", "agent:x:d2", "agent:x:d1"]);
  });

  it("skips a starred definition the agent has not reported (or no longer has)", () => {
    const entries = favoriteEntries([], [agent("x", ["gone", "d1"])], { x: [def("d1")] });
    expect(entries.map((e) => e.key)).toEqual(["agent:x:d1"]);
    expect(favoriteEntries([], [agent("z", ["d1"])], {})).toEqual([]);
  });

  it("leaves agents out when asked to", () => {
    const entries = favoriteEntries(
      [conn("a", true)],
      [agent("x", ["d1"])],
      { x: [def("d1")] },
      false
    );
    expect(entries.map((e) => e.key)).toEqual(["saved:a"]);
  });
});

describe("favorite toggles", () => {
  beforeEach(() => {
    store.updateConnection.mockClear();
    store.updateRemoteAgent.mockClear();
  });

  it("names the action by the current state", () => {
    expect(favoriteToggleLabel(false)).toBe("Add to favorites");
    expect(favoriteToggleLabel(true)).toBe("Remove from favorites");
  });

  it("stars and unstars a saved connection through updateConnection", async () => {
    view.connections = [conn("a"), conn("b", true)];
    await toggleConnectionFavorite("a");
    await toggleConnectionFavorite("b");
    await toggleConnectionFavorite("missing");
    expect(store.updateConnection.mock.calls).toEqual([
      [expect.objectContaining({ id: "a", favorite: true })],
      [expect.objectContaining({ id: "b", favorite: false })],
    ]);
  });

  it("adds and removes an agent definition id on the saved agent", () => {
    view.remoteAgents = [agent("x", ["d1"])];
    toggleAgentDefinitionFavorite("x", "d2");
    toggleAgentDefinitionFavorite("x", "d1");
    toggleAgentDefinitionFavorite("missing", "d1");
    expect(store.updateRemoteAgent.mock.calls).toEqual([
      [expect.objectContaining({ id: "x", favoriteConnections: ["d1", "d2"] })],
      [expect.objectContaining({ id: "x", favoriteConnections: [] })],
    ]);
    expect(isAgentDefinitionFavorite(agent("x", ["d1"]), "d1")).toBe(true);
    expect(isAgentDefinitionFavorite(agent("x"), "d1")).toBe(false);
    expect(isAgentDefinitionFavorite(undefined, "d1")).toBe(false);
  });
});
