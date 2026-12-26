/**
 * The Favorites group's agent rows (#7230): a connection starred on a remote
 * agent is listed with the agent's name, opens on Enter (connecting the agent
 * first when needed) and is unstarred on the agent. One kept while its agent is
 * offline (#7237) shows the agent's state and connects it before opening, the
 * way every other "Connect agent" does (#7307): it asks for what it needs and
 * says why it failed. Each row has the tree's hover Connect button (#7307).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { treeRowPaddingLeft } from "./TreeRow";
import { treeRowActionSlots } from "@/test/treeRowActionSlots";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { SavedConnection } from "@/types/connection";
import type { FavoriteEntry } from "@/utils/connectionFavorites";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";

const state = vi.hoisted(() => ({ connectionState: "connected" as string }));
const store = vi.hoisted(() => ({
  connectRemoteAgent: vi.fn(() => {
    state.connectionState = "connected";
    return Promise.resolve();
  }),
  startAndAttachAgentPersistentSession: vi.fn(() => Promise.resolve()),
  openAgentDefinitionEditorTab: vi.fn(),
  updateRemoteAgent: vi.fn(),
  updateAgentDef: vi.fn(() => Promise.resolve()),
  updateConnection: vi.fn(() => Promise.resolve("c1")),
  requestPassword: vi.fn(),
  connectionTypes: [] as { typeId: string; displayName: string }[],
  automations: [] as unknown[],
}));
/** The shared "Connect agent" path (#6063); the real one asks and unlocks. */
const connectAgentWithCredentials = vi.hoisted(() =>
  vi.fn(
    async (
      agent: { id: string },
      deps: { connectRemoteAgent: (id: string) => Promise<void> }
    ): Promise<boolean> => {
      await deps.connectRemoteAgent(agent.id);
      return true;
    }
  )
);
const openAgentDefinition = vi.hoisted(() => vi.fn());
const listAgentConnections = vi.hoisted(() =>
  vi.fn(() => Promise.resolve({ connections: [] as unknown[], folders: [] }))
);
const toastInfo = vi.hoisted(() => vi.fn());
const toastFailure = vi.hoisted(() => vi.fn());
const agentsView = vi.hoisted(() => () => ({
  remoteAgents: [
    {
      id: "x",
      name: "Lab",
      config: { host: "lab.example.com", port: 22, username: "ops", authMethod: "password" },
      connectionState: state.connectionState,
      favoriteConnections: ["d1"],
    },
  ],
  agentDefinitions: {},
}));
vi.mock("@/store/appStore", () => ({
  useAppStore: Object.assign((select: (s: typeof store) => unknown) => select(store), {
    getState: () => store,
  }),
}));
vi.mock("@/store/agentsBridge", () => ({ currentAgentsView: agentsView }));
vi.mock("@/store/useProjectedAgents", () => ({ useProjectedAgents: agentsView }));
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials }));
vi.mock("@/services/api", () => ({ listAgentConnections }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo, failure: toastFailure } };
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

const onConnect = vi.fn();

function render(
  entries: FavoriteEntry[],
  connectionState = "connected",
  folders: { id: string; name: string; parentId: string | null; isExpanded: boolean }[] = []
) {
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
          onConnect,
          onEdit: vi.fn(),
          folders,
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

  it("starts its rows where Saved's root rows start (favorites-2, #7524)", () => {
    const row = q("favorite-item-agent:x:d1")!;
    expect(row.style.paddingLeft).toBe(`${treeRowPaddingLeft(0)}px`);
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

  it("connects the agent the way every Connect agent does (#7307)", async () => {
    state.connectionState = "disconnected";
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    // The shared path unlocks the credential store and asks for the password.
    expect(connectAgentWithCredentials).toHaveBeenCalledWith(
      expect.objectContaining({ id: "x", name: "Lab" }),
      expect.objectContaining({
        requestPassword: store.requestPassword,
        connectRemoteAgent: store.connectRemoteAgent,
      })
    );
  });

  it("edits from its menu's Edit… and unstars on the agent with its star", async () => {
    const row = q("favorite-item-agent:x:d1")!;
    rightClick(row);
    await act(async () => chooseMenuItem("context-favorite-edit"));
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

  it("says why when the agent does not connect (#7307)", async () => {
    render([offlineEntry], "disconnected");
    connectAgentWithCredentials.mockRejectedValueOnce(new Error("Connection refused"));
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(listAgentConnections).not.toHaveBeenCalled();
    expect(openAgentDefinition).not.toHaveBeenCalled();
    expect(toastFailure).toHaveBeenCalledTimes(1);
    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't connect to “Lab”",
        retry: expect.any(Function),
        link: expect.objectContaining({ label: "Show agent" }),
      })
    );
  });

  it("says why when editing it cannot connect the agent (#7307)", async () => {
    render([offlineEntry], "disconnected");
    connectAgentWithCredentials.mockRejectedValueOnce(new Error("Connection refused"));
    const row = q("favorite-item-agent:x:d1")!;
    rightClick(row);
    await act(async () => chooseMenuItem("context-favorite-edit"));
    expect(store.openAgentDefinitionEditorTab).not.toHaveBeenCalled();
    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't connect to “Lab”" })
    );
  });

  it("opens nothing, and says nothing, when the user declines the prompt", async () => {
    render([offlineEntry], "disconnected");
    connectAgentWithCredentials.mockResolvedValueOnce(false);
    const row = q("favorite-item-agent:x:d1")!;
    await act(async () => {
      row.focus();
      key(row, "Enter");
    });
    expect(listAgentConnections).not.toHaveBeenCalled();
    expect(openAgentDefinition).not.toHaveBeenCalled();
    expect(toastFailure).not.toHaveBeenCalled();
  });
});

describe("FavoritesGroup — the hover Connect button (#7307)", () => {
  const saved = {
    id: "s1",
    name: "prod-web",
    folderId: null,
    config: { type: "local", config: {} },
  } as unknown as SavedConnection;
  const savedEntry: FavoriteEntry = { kind: "saved", key: "saved:s1", connection: saved };

  it("connects a saved favorite", () => {
    render([savedEntry]);
    const connect = q("favorite-connect-saved:s1")!;
    expect(connect.getAttribute("aria-label")).toBe("Connect to prod-web");
    act(() => connect.click());
    expect(onConnect).toHaveBeenCalledWith(saved);
  });

  it("opens an agent favorite", async () => {
    const connect = q("favorite-connect-agent:x:d1")!;
    expect(connect.getAttribute("aria-label")).toBe("Connect to bench shell");
    await act(async () => connect.click());
    expect(openAgentDefinition).toHaveBeenCalledWith("x", definition);
  });

  it("sits beside the row button, after the star, out of the tab order", () => {
    const connect = q("favorite-connect-agent:x:d1")!;
    const star = q("favorite-unstar-agent:x:d1")!;
    expect(connect.parentElement!.closest("button")).toBeNull();
    expect(connect.closest(".connection-tree__item-row")).not.toBeNull();
    expect(connect.tabIndex).toBe(-1);
    // The tree row's one order (#8115): the star, Connect, then the "…".
    expect(star.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(treeRowActionSlots(q("favorite-item-agent:x:d1")!)).toEqual(["star", "action", "more"]);
  });
});

describe("FavoritesGroup — one row menu and keys (#7966)", () => {
  const saved: SavedConnection = {
    id: "c1",
    name: "web-01",
    folderId: null,
    favorite: true,
    config: { type: "local", config: {} },
  };
  const savedEntry: FavoriteEntry = { kind: "saved", key: "saved:c1", connection: saved };
  /** A menu entry's words without the key hint after them. */
  const words = (entry: string) =>
    entry.replace(/(Enter|F2|Delete)$/, "").replace(/(Ctrl|⌘|Cmd)\+Shift\+[↑↓]$/, "");

  it("opens one menu by right-click, … and Shift+F10, in the shared words", () => {
    render([savedEntry]);
    const entries = expectOneRowMenu(q("favorite-item-saved:c1")!).map(words);
    // Move up / Move down: the user's order (#7977).
    expect(entries).toEqual([
      "Connect",
      "Connect in new panel",
      "Edit…",
      "Rename",
      "Move up",
      "Move down",
      "---",
      "Remove from favorites",
    ]);
    expect(q("favorite-more-saved:c1")).not.toBeNull();
  });

  it("renames a saved favorite in place with F2", async () => {
    render([savedEntry]);
    const row = q("favorite-item-saved:c1")!;
    act(() => row.focus());
    keyDown(row, "F2");
    expect(renameField()!.value).toBe("web-01");
    typeIn(renameField()!, "web-02");
    await act(async () => keyDown(renameField()!, "Enter"));
    expect(store.updateConnection).toHaveBeenCalledWith({ ...saved, name: "web-02" });
  });

  it("renames an agent favorite on its agent; Escape keeps the name", async () => {
    const row = q("favorite-item-agent:x:d1")!;
    act(() => row.focus());
    keyDown(row, "F2");
    keyDown(renameField()!, "Escape");
    expect(renameField()).toBeNull();
    expect(store.updateAgentDef).not.toHaveBeenCalled();
    keyDown(q("favorite-item-agent:x:d1")!, "F2");
    typeIn(renameField()!, "bench");
    await act(async () => keyDown(renameField()!, "Enter"));
    expect(store.updateAgentDef).toHaveBeenCalledWith("x", { id: "d1", name: "bench" });
  });

  it("does not rename an agent favorite its offline agent has not reported", () => {
    render([offlineEntry], "disconnected");
    const row = q("favorite-item-agent:x:d1")!;
    act(() => row.focus());
    keyDown(row, "F2");
    expect(renameField()).toBeNull();
    rightClick(row);
    const item = document.querySelector(`[data-testid="context-favorite-rename"]`);
    expect(item!.getAttribute("data-disabled")).not.toBeNull();
  });
});

describe("FavoritesGroup — the row tooltip (#8229)", () => {
  const saved: SavedConnection = {
    id: "c1",
    name: "web-01",
    folderId: "infra",
    favorite: true,
    config: { type: "ssh", config: { host: "web.example.com", username: "deploy", port: 2222 } },
  };
  const savedEntry: FavoriteEntry = { kind: "saved", key: "saved:c1", connection: saved };
  const folders = [
    { id: "work", name: "Work", parentId: null, isExpanded: true },
    { id: "infra", name: "Infra", parentId: "work", isExpanded: true },
  ];

  it("starts with the name, then the type and address, then the folder", () => {
    render([savedEntry], "connected", folders);
    const row = q("favorite-item-saved:c1")!;
    expect(row.getAttribute("title")).toBeNull();
    expect(row.getAttribute("aria-description")).toBe(
      "SSH · deploy@web.example.com:2222\nIn Work / Infra"
    );
    expect(row.getAttribute("aria-description")).not.toContain("Double-click");
  });

  it("says an agent favorite's state and the agent it is on", () => {
    render([offlineEntry], "disconnected");
    expect(q("favorite-item-agent:x:d1")!.getAttribute("aria-description")).toBe(
      "Not connected\nShell\nOn Lab"
    );
  });
});
