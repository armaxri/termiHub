/**
 * Favorite connections (#7230): which rows the Favorites group lists, and the
 * toggles. A starred agent connection keeps its look while the agent is offline
 * (#7237).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";

const view = vi.hoisted(() => ({
  connections: [] as SavedConnection[],
  remoteAgents: [] as RemoteAgentDefinition[],
  agentDefinitions: {} as Record<string, AgentDefinitionInfo[]>,
}));
const store = vi.hoisted(() => ({
  updateConnection: vi.fn(() => Promise.resolve("id")),
  updateRemoteAgent: vi.fn(),
}));
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: view.connections, folders: [] }),
}));
vi.mock("@/store/agentsBridge", () => ({
  currentAgentsView: () => ({
    remoteAgents: view.remoteAgents,
    agentDefinitions: view.agentDefinitions,
  }),
}));
vi.mock("@/store/appStore", () => ({ useAppStore: { getState: () => store } }));

import {
  agentFavoriteCandidates,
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
    view.agentDefinitions = {};
    toggleAgentDefinitionFavorite("x", "d2");
    toggleAgentDefinitionFavorite("x", "d1");
    toggleAgentDefinitionFavorite("missing", "d1");
    expect(store.updateRemoteAgent.mock.calls).toEqual([
      [expect.objectContaining({ id: "x", favoriteConnections: ["d1", "d2"] })],
      [
        expect.objectContaining({
          id: "x",
          favoriteConnections: [],
          favoriteConnectionDetails: {},
        }),
      ],
    ]);
    expect(isAgentDefinitionFavorite(agent("x", ["d1"]), "d1")).toBe(true);
    expect(isAgentDefinitionFavorite(agent("x"), "d1")).toBe(false);
    expect(isAgentDefinitionFavorite(undefined, "d1")).toBe(false);
  });
});

/** The look kept for `def(id)`. */
const look = (id: string) => ({ name: `def ${id}`, sessionType: "shell" });

function offlineAgent(id: string, starred: string[], kept: string[]): RemoteAgentDefinition {
  return {
    ...agent(id, starred),
    connectionState: "disconnected",
    favoriteConnectionDetails: Object.fromEntries(kept.map((k) => [k, look(k)])),
  };
}

describe("favorites of an offline agent (#7237)", () => {
  beforeEach(() => {
    store.updateRemoteAgent.mockClear();
  });

  it("lists a starred definition from its kept look before the agent reports", () => {
    const entries = favoriteEntries([], [offlineAgent("x", ["d2", "d1"], ["d1", "d2"])], {});
    expect(entries).toEqual([
      expect.objectContaining({
        kind: "agent",
        key: "agent:x:d2",
        definitionId: "d2",
        details: look("d2"),
        definition: null,
      }),
      expect.objectContaining({ key: "agent:x:d1", definition: null }),
    ]);
  });

  it("skips a starred id with no kept look", () => {
    expect(favoriteEntries([], [offlineAgent("x", ["d1", "d2"], ["d2"])], {})).toEqual([
      expect.objectContaining({ key: "agent:x:d2" }),
    ]);
  });

  it("prefers what the agent reports over the kept look, once it has", () => {
    const renamed = { ...def("d1"), name: "renamed", iconEmoji: "🔧" };
    const entries = favoriteEntries([], [offlineAgent("x", ["d1", "gone"], ["d1", "gone"])], {
      x: [renamed],
    });
    expect(entries).toEqual([
      expect.objectContaining({
        key: "agent:x:d1",
        details: { name: "renamed", sessionType: "shell", iconEmoji: "🔧" },
        definition: renamed,
      }),
    ]);
  });

  it("keeps the definition's look when it is starred", () => {
    view.remoteAgents = [agent("x")];
    view.agentDefinitions = {
      x: [{ ...def("d1"), config: { shell: "zsh" }, icon: "server", iconColor: "teal" }],
    };
    toggleAgentDefinitionFavorite("x", "d1");
    expect(store.updateRemoteAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        favoriteConnections: ["d1"],
        favoriteConnectionDetails: {
          d1: {
            name: "def d1",
            sessionType: "shell",
            shell: "zsh",
            icon: "server",
            iconColor: "teal",
          },
        },
      })
    );
  });

  it("drops the kept look when it is unstarred", () => {
    view.remoteAgents = [offlineAgent("x", ["d1", "d2"], ["d1", "d2"])];
    view.agentDefinitions = {};
    toggleAgentDefinitionFavorite("x", "d1");
    expect(store.updateRemoteAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        favoriteConnections: ["d2"],
        favoriteConnectionDetails: { d2: look("d2") },
      })
    );
  });
});

describe("agentFavoriteCandidates (#7237)", () => {
  it("offers every reported definition, and an offline agent's starred ones", () => {
    const candidates = agentFavoriteCandidates(
      [agent("x", ["d2"]), offlineAgent("y", ["d9", "d8"], ["d9"])],
      { x: [def("d1"), def("d2")] }
    );
    expect(candidates.map((c) => [c.key, c.starred, c.agent.id, c.details.name])).toEqual([
      ["agent:x:d1", false, "x", "def d1"],
      ["agent:x:d2", true, "x", "def d2"],
      ["agent:y:d9", true, "y", "def d9"],
    ]);
  });
});
