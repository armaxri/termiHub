/**
 * The Favorites group's agent rows (#7230): a connection starred on a remote
 * agent is listed with the agent's name, opens on Enter (connecting the agent
 * first when needed) and is unstarred on the agent. One kept while its agent is
 * offline (#7237) shows the agent's state and connects it before opening.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { FavoriteEntry } from "@/utils/connectionFavorites";

const state = vi.hoisted(() => ({ connectionState: "connected" as string }));
const store = vi.hoisted(() => ({
  connectRemoteAgent: vi.fn(() => {
    state.connectionState = "connected";
    return Promise.resolve();
  }),
  startAndAttachAgentPersistentSession: vi.fn(() => Promise.resolve()),
  openAgentDefinitionEditorTab: vi.fn(),
  updateRemoteAgent: vi.fn(),
}));
const openAgentDefinition = vi.hoisted(() => vi.fn());
const listAgentConnections = vi.hoisted(() =>
  vi.fn(() => Promise.resolve({ connections: [] as unknown[], folders: [] }))
);
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/store/appStore", () => ({ useAppStore: { getState: () => store } }));
vi.mock("@/store/agentsBridge", () => ({
  currentAgentsView: () => ({
    remoteAgents: [
      { id: "x", name: "Lab", connectionState: state.connectionState, favoriteConnections: ["d1"] },
    ],
    agentDefinitions: {},
  }),
}));
vi.mock("@/services/api", () => ({ listAgentConnections }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo } };
});
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: [] }),
}));
vi.mock("@/utils/openAgentDefinition", () => ({ openAgentDefinition }));

import { FavoritesGroup } from "./FavoritesGroup";

const agent = {
  id: "x",
  name: "Lab",
  favoriteConnections: ["d1"],
} as unknown as RemoteAgentDefinition;
const definition: AgentDefinitionInfo = {
  id: "d1",
  name: "bench shell",
  sessionType: "shell",
  config: {},
  persistent: false,
  folderId: null,
};
const details = { name: "bench shell", sessionType: "shell" };
const liveEntry: FavoriteEntry = {
  kind: "agent",
  key: "agent:x:d1",
  agent,
  definitionId: "d1",
  details,
  definition,
};
/** The same favorite after a restart: only its kept look, the agent offline. */
const offlineEntry: FavoriteEntry = { ...liveEntry, definition: null };

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(entries: FavoriteEntry[], connectionState = "connected") {
  state.connectionState = connectionState;
  const shown = entries.map((e) =>
    e.kind === "agent"
      ? {
          ...e,
          agent: {
            ...e.agent,
            connectionState: connectionState as RemoteAgentDefinition["connectionState"],
          },
        }
      : e
  );
  act(() =>
    root.render(
      React.createElement(TooltipProvider, {
        children: React.createElement(FavoritesGroup, {
          entries: shown,
          onConnect: vi.fn(),
          onEdit: vi.fn(),
        }),
      })
    )
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  render([liveEntry]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function key(el: HTMLElement, k: string) {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
}

describe("FavoritesGroup — agent rows (#7230)", () => {
  it("names the agent the connection is saved on", () => {
    const row = q("favorite-item-agent:x:d1")!;
    expect(row.textContent).toContain("bench shell");
    expect(q("favorite-agent-agent:x:d1")!.textContent).toBe("On Lab");
  });

  it("opens on Enter", async () => {
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(store.connectRemoteAgent).not.toHaveBeenCalled();
    expect(openAgentDefinition).toHaveBeenCalledWith("x", definition);
  });

  it("connects a disconnected agent first", async () => {
    state.connectionState = "disconnected";
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(store.connectRemoteAgent).toHaveBeenCalledWith("x");
    expect(openAgentDefinition).toHaveBeenCalledWith("x", definition);
  });

  it("edits on F2 and unstars on the agent with its star", async () => {
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "F2");
    });
    expect(store.openAgentDefinitionEditorTab).toHaveBeenCalledWith("x", "d1");
    act(() => q("favorite-unstar-agent:x:d1")!.click());
    expect(store.updateRemoteAgent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "x", favoriteConnections: [] })
    );
  });
});

describe("FavoritesGroup — a favorite kept while its agent is offline (#7237)", () => {
  it("shows the kept name and the agent's state, muted", () => {
    render([offlineEntry], "disconnected");
    const row = q("favorite-item-agent:x:d1")!;
    expect(row.textContent).toContain("bench shell");
    expect(q("favorite-agent-agent:x:d1")!.textContent).toBe("On Lab · Not connected");
    expect(row.className).toContain("connection-tree__item--unavailable");
  });

  it("says the agent is connecting while it connects", () => {
    render([offlineEntry], "connecting");
    expect(q("favorite-agent-agent:x:d1")!.textContent).toBe("On Lab · Connecting");
  });

  it("connects the agent, then opens the definition it reports", async () => {
    render([offlineEntry], "disconnected");
    listAgentConnections.mockResolvedValueOnce({ connections: [definition], folders: [] });
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(store.connectRemoteAgent).toHaveBeenCalledWith("x");
    expect(listAgentConnections).toHaveBeenCalledWith("x");
    expect(openAgentDefinition).toHaveBeenCalledWith("x", definition);
  });

  it("says so when the agent no longer has the connection", async () => {
    render([offlineEntry], "disconnected");
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(openAgentDefinition).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith("bench shell is no longer saved on Lab.");
  });

  it("opens nothing when the agent does not connect", async () => {
    render([offlineEntry], "disconnected");
    store.connectRemoteAgent.mockImplementationOnce(() => Promise.resolve());
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(listAgentConnections).not.toHaveBeenCalled();
    expect(openAgentDefinition).not.toHaveBeenCalled();
  });
});
