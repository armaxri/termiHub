/**
 * Settings ▸ Passwords list of connections with a saved secret (#6965): built
 * from key names only, with Forget behind a confirmation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { useAppStore } from "@/store/appStore";
import type { SavedSecretOwner } from "@/types/generated/SavedSecretOwner";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest, type AgentsView } from "@/store/agentsBridge";
import type { SavedConnection } from "@/types/connection";
import {
  chooseMenuItem,
  entriesByRightClick,
  entriesByShiftF10,
  keyDown,
  pressOnRow,
  rightClick,
} from "@/test/rowMenuContract";
import {
  SavedConnectionSecretsSettings,
  forgetAllTitle,
  leftoverOrigin,
  ownerShortId,
  resolveSavedSecretOwner,
  savedForLabel,
  savedKindsLabel,
} from "./SavedConnectionSecretsSettings";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), failure: vi.fn() },
  };
});

import { toast, TooltipProvider } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";

const OWNERS: SavedSecretOwner[] = [
  { ownerId: "conn-b", name: "Bastion", kinds: ["keyPassphrase", "field"] },
  { ownerId: "conn-a", name: "Web", kinds: ["password"] },
  { ownerId: "1a2b3c4d-0000-4000-8000-000000000001", name: null, kinds: ["password"] },
  { ownerId: "9f8e7d6c-0000-4000-8000-000000000002", name: null, kinds: ["password"] },
];

function saved(id: string, name: string): SavedConnection {
  return { id, name, folderId: null } as unknown as SavedConnection;
}

let container: HTMLDivElement;
let root: Root;
let backend: FakeBackend;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  act(() =>
    root.render(
      <TooltipProvider>
        <SavedConnectionSecretsSettings />
      </TooltipProvider>
    )
  );
  await flush();
}

async function click(testId: string) {
  await act(async () => (query(testId) as HTMLButtonElement).click());
  await flush();
}

/** Choose "Forget…" from the row's shared menu (#9321). */
async function forgetByMenu(ownerId: string) {
  rightClick(query(`saved-connection-secret-${ownerId}`)!);
  chooseMenuItem(`saved-connection-secret-forget-${ownerId}`);
  await flush();
}

describe("SavedConnectionSecretsSettings (#6965)", () => {
  let owners: SavedSecretOwner[] | null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    owners = [...OWNERS];
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
      requestUnlock: vi.fn().mockResolvedValue(true),
    });
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("conn-a", "Web"), saved("conn-b", "Bastion")],
    });
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
    backend = fakeBackend({
      list_saved_secret_owners: () => owners,
      forget_saved_secrets: ({ ownerId }) => {
        const before = owners?.length ?? 0;
        owners = (owners ?? []).filter((o) => o.ownerId !== ownerId);
        return before - owners.length;
      },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setConnectionsViewForTest({ folders: [], connections: [] });
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
    vi.clearAllMocks();
  });

  it("lists every connection with a saved secret, by name and kind", async () => {
    await render();

    expect(query("saved-connection-secrets-count")?.textContent).toContain(
      "Saved for 2 connections"
    );
    expect(query("saved-connection-secret-conn-b")?.textContent).toContain("Bastion");
    expect(query("saved-connection-secret-conn-b")?.textContent).toContain(
      "Key passphrase · Other secrets"
    );
    // Listing never reads a secret.
    expect(backend.callsTo("forget_saved_secrets")).toEqual([]);
  });

  it("forgets one connection's secrets after confirming, and drops its row", async () => {
    await render();

    await forgetByMenu("conn-a");
    await click("saved-connection-secret-forget-confirm");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([{ ownerId: "conn-a" }]);
    expect(query("saved-connection-secret-conn-a")).toBeNull();
    expect(query("saved-connection-secrets-count")?.textContent).toContain(
      "Saved for 1 connection"
    );
  });

  it("starts Forget with Delete on the focused row", async () => {
    await render();

    pressOnRow(query("saved-connection-secret-conn-a")!, "Delete");
    await flush();
    await click("saved-connection-secret-forget-confirm");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([{ ownerId: "conn-a" }]);
  });

  it("forgets nothing when the confirmation is canceled", async () => {
    await render();

    await forgetByMenu("conn-a");
    await click("saved-connection-secret-forget-cancel");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([]);
    expect(query("saved-connection-secret-conn-a")).toBeTruthy();
  });

  it("says why a forget failed", async () => {
    backend.handle({
      forget_saved_secrets: () => {
        throw new Error("store is locked");
      },
    });
    await render();

    await forgetByMenu("conn-a");
    await click("saved-connection-secret-forget-confirm");

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    const shown = vi.mocked(toast.failure).mock.calls[0][0];
    expect(shown.title).toBe("Couldn't forget the saved secrets of “Web”");
    expect(errorMessage(shown.reason)).toContain("store is locked");
    expect(query("saved-connection-secret-conn-a")).toBeTruthy();
  });

  it("groups leftovers under one count, apart from the connections, each told apart (#9321)", async () => {
    await render();

    expect(query("saved-connection-secrets-leftovers-title")?.textContent).toBe(
      "Not used by any connection (2)"
    );
    const leftovers = query("saved-connection-secrets-leftovers-list")!;
    const rows = Array.from(leftovers.querySelectorAll("li")).map((li) => li.textContent);
    expect(rows).toEqual([
      expect.stringContaining("Deleted connection"),
      expect.stringContaining("Deleted connection"),
    ]);
    // The same kind twice, but each row carries its own short id.
    expect(rows[0]).toContain("Password · ID 1a2b3c4d");
    expect(rows[1]).toContain("Password · ID 9f8e7d6c");
    expect(rows[0]).not.toContain("Unknown connection");
    // The connections list holds the connections only.
    const list = query("saved-connection-secrets-list")!;
    expect(
      list.querySelector(
        '[data-testid="saved-connection-secret-1a2b3c4d-0000-4000-8000-000000000001"]'
      )
    ).toBeNull();
  });

  it("forgets every leftover after one confirm naming the count, and only them", async () => {
    await render();

    await click("saved-connection-secrets-forget-all");
    expect(document.body.textContent).toContain("Forget 2 unused saved secret entries?");
    await click("saved-connection-secrets-forget-all-confirm");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([
      { ownerId: "1a2b3c4d-0000-4000-8000-000000000001" },
      { ownerId: "9f8e7d6c-0000-4000-8000-000000000002" },
    ]);
    expect(query("saved-connection-secrets-leftovers")).toBeNull();
    expect(query("saved-connection-secret-conn-a")).toBeTruthy();
    expect(query("saved-connection-secret-conn-b")).toBeTruthy();
  });

  it("forgets no leftover when Forget all is canceled", async () => {
    await render();

    await click("saved-connection-secrets-forget-all");
    await click("saved-connection-secrets-forget-all-cancel");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([]);
    expect(query("saved-connection-secrets-leftovers")).toBeTruthy();
  });

  it("says how many leftovers could not be forgotten", async () => {
    backend.handle({
      forget_saved_secrets: ({ ownerId }) => {
        if (ownerId === "9f8e7d6c-0000-4000-8000-000000000002") throw new Error("store is locked");
        owners = (owners ?? []).filter((o) => o.ownerId !== ownerId);
        return 1;
      },
    });
    await render();

    await click("saved-connection-secrets-forget-all");
    await click("saved-connection-secrets-forget-all-confirm");

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.failure).mock.calls[0][0].title).toBe(
      "Couldn't forget 1 of the unused entries"
    );
    expect(query("saved-connection-secrets-leftovers-title")?.textContent).toBe(
      "Not used by any connection (1)"
    );
  });

  it("opens a named row's connection from its name and from its menu", async () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    await render();

    await click("saved-connection-secret-conn-a-open");
    expect(openConnectionEditorTab).toHaveBeenCalledWith("conn-a");

    rightClick(query("saved-connection-secret-conn-b")!);
    chooseMenuItem("saved-connection-secret-conn-b-menu-edit");
    expect(openConnectionEditorTab).toHaveBeenLastCalledWith("conn-b");
  });

  it("gives a leftover row only Forget, and a named row Edit connection then Forget", async () => {
    await render();

    expect(entriesByRightClick(query("saved-connection-secret-conn-a")!)).toEqual([
      "Edit connection…",
      "---",
      "Forget…Delete",
    ]);
    expect(
      entriesByRightClick(query("saved-connection-secret-1a2b3c4d-0000-4000-8000-000000000001")!)
    ).toEqual(["---", "Forget…Delete"]);
    expect(query("saved-connection-secret-1a2b3c4d-0000-4000-8000-000000000001-open")).toBeNull();
  });

  it("offers to unlock while the store cannot list its keys", async () => {
    owners = null;
    await render();

    expect(query("saved-connection-secrets-locked")).toBeTruthy();
    expect(query("saved-connection-secrets-list")).toBeNull();
  });

  it("says when no connection has a saved secret", async () => {
    owners = [];
    await render();

    const empty = query("saved-connection-secrets-empty")!;
    expect(empty.classList.contains("ui-empty--panel")).toBe(true);
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No saved passwords yet");
  });

  it("shows nothing with credential storage off", async () => {
    useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unlocked" } });
    await render();

    expect(query("saved-connection-secrets")).toBeNull();
    expect(backend.callsTo("list_saved_secret_owners")).toEqual([]);
  });

  describe("keys, as in Shared credentials (#9758)", () => {
    const LEFTOVER_A = "1a2b3c4d-0000-4000-8000-000000000001";
    const LEFTOVER_B = "9f8e7d6c-0000-4000-8000-000000000002";

    function row(ownerId: string): HTMLElement {
      return query(`saved-connection-secret-${ownerId}`)!;
    }

    /** The elements Tab stops at inside `el`. */
    function tabStops(el: Element): Element[] {
      return Array.from(el.querySelectorAll<HTMLElement>("button, a, input, [tabindex]")).filter(
        (e) => e.tabIndex >= 0
      );
    }

    it("makes each list a labelled tree with one Tab stop", async () => {
      await render();

      const list = query("saved-connection-secrets-list")!;
      expect(list.getAttribute("role")).toBe("tree");
      expect(list.getAttribute("aria-label")).toBe("Saved connection passwords");
      expect(tabStops(list)).toEqual([row("conn-b")]);

      const leftovers = query("saved-connection-secrets-leftovers-list")!;
      expect(leftovers.getAttribute("role")).toBe("tree");
      expect(leftovers.getAttribute("aria-label")).toBe("Not used by any connection");
      expect(tabStops(leftovers)).toEqual([row(LEFTOVER_A)]);
      expect(row("conn-b").getAttribute("role")).toBe("treeitem");
    });

    it("moves between rows with the arrows, Home and End", async () => {
      await render();

      pressOnRow(row("conn-b"), "ArrowDown");
      expect(document.activeElement).toBe(row("conn-a"));
      keyDown(row("conn-a"), "Home");
      expect(document.activeElement).toBe(row("conn-b"));
      keyDown(row("conn-b"), "End");
      expect(document.activeElement).toBe(row("conn-a"));
      // The roving stop follows focus.
      expect(tabStops(query("saved-connection-secrets-list")!)).toEqual([row("conn-a")]);
    });

    it("opens the focused row's editor with Enter", async () => {
      const openConnectionEditorTab = vi.fn();
      useAppStore.setState({ openConnectionEditorTab });
      await render();

      pressOnRow(row("conn-a"), "Enter");

      expect(openConnectionEditorTab).toHaveBeenCalledWith("conn-a");
    });

    it("opens nothing with Enter on a leftover", async () => {
      const openConnectionEditorTab = vi.fn();
      useAppStore.setState({ openConnectionEditorTab });
      await render();

      pressOnRow(row(LEFTOVER_A), "Enter");

      expect(openConnectionEditorTab).not.toHaveBeenCalled();
      expect(query("saved-connection-secret-forget-confirm")).toBeNull();
    });

    it("opens the row menu with Shift+F10", async () => {
      await render();

      expect(entriesByShiftF10(row("conn-a"))).toEqual([
        "Edit connection…",
        "---",
        "Forget…Delete",
      ]);
    });

    it("starts Forget on a leftover with Delete", async () => {
      await render();

      pressOnRow(row(LEFTOVER_B), "Delete");
      await flush();
      await click("saved-connection-secret-forget-confirm");

      expect(backend.callsTo("forget_saved_secrets")).toEqual([{ ownerId: LEFTOVER_B }]);
    });

    it("moves focus to the next row after a Forget", async () => {
      await render();

      pressOnRow(row("conn-b"), "Delete");
      await flush();
      await click("saved-connection-secret-forget-confirm");

      expect(row("conn-b")).toBeNull();
      expect(document.activeElement).toBe(row("conn-a"));
    });

    it("moves focus to the row before after forgetting the last row", async () => {
      await render();

      pressOnRow(row(LEFTOVER_B), "Delete");
      await flush();
      await click("saved-connection-secret-forget-confirm");

      expect(row(LEFTOVER_B)).toBeNull();
      expect(document.activeElement).toBe(row(LEFTOVER_A));
    });
  });
});

describe("saved secret labels", () => {
  it("names the kinds and the count", () => {
    expect(savedKindsLabel(["password", "sudoPassword"])).toBe("Password · Sudo password");
    expect(savedForLabel(1)).toBe("Saved for 1 connection");
    expect(savedForLabel(2)).toBe("Saved for 2 connections");
  });
});

describe("resolveSavedSecretOwner (#9321)", () => {
  const agents: AgentsView = {
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [{ id: "agent-lab", name: "Lab" } as AgentsView["remoteAgents"][number]],
    agentDefinitions: {
      "agent-lab": [
        { id: "def-vnc", name: "Lab VNC" } as AgentsView["agentDefinitions"][string][number],
      ],
    },
  };
  const lookup = { connections: [{ id: "c-1", name: "Web" }], agents };
  const owner = (ownerId: string, name: string | null = null): SavedSecretOwner => ({
    ownerId,
    name,
    kinds: ["password"],
  });

  it("opens a file connection by its id inside the scoped owner id", () => {
    const scope = "0f9e8d7c-1111-2222-3333-444455556666";
    expect(
      resolveSavedSecretOwner(owner(`connection-file:${scope}:c-1`, "Web (team.json)"), lookup)
    ).toMatchObject({
      kind: "inUse",
      name: "Web (team.json)",
      open: { kind: "connection", id: "c-1" },
    });
  });

  it("names a legacy bare id of a live connection instead of calling it a leftover", () => {
    expect(resolveSavedSecretOwner(owner("c-1"), lookup)).toMatchObject({
      kind: "inUse",
      name: "Web",
      open: { kind: "connection", id: "c-1" },
    });
  });

  it("opens an agent's own editor for an agent's secret", () => {
    expect(resolveSavedSecretOwner(owner("agent-lab", "Lab"), lookup)).toMatchObject({
      kind: "inUse",
      open: { kind: "connection", id: "agent-lab" },
    });
  });

  it("opens an agent-hosted remote desktop's definition", () => {
    expect(
      resolveSavedSecretOwner(owner("agent-graphical:agent-lab:def-vnc"), lookup)
    ).toMatchObject({
      kind: "inUse",
      name: "Lab VNC (Lab)",
      open: { kind: "agentDefinition", agentId: "agent-lab", id: "def-vnc" },
    });
  });

  it("never calls an agent-hosted remote desktop a leftover, even with the agent unknown", () => {
    expect(resolveSavedSecretOwner(owner("agent-graphical:agent-x:def-y"), lookup)).toMatchObject({
      kind: "inUse",
      name: "Remote desktop on a removed agent",
      open: null,
    });
  });

  it("keeps a named owner with no editor (an embedded server) without an open action", () => {
    expect(
      resolveSavedSecretOwner(owner("embedded-server:srv-1:ftp", "Files (FTP login)"), lookup)
    ).toMatchObject({ kind: "inUse", name: "Files (FTP login)", open: null });
  });

  it("calls an unknown owner a leftover and says what it was", () => {
    expect(resolveSavedSecretOwner(owner("embedded-server:srv-9:ftp"), lookup)).toMatchObject({
      kind: "leftover",
      origin: "Removed embedded server",
      shortId: "ftp",
    });
    expect(leftoverOrigin("connection-file:s:c-9")).toBe("Connection from a removed file");
    expect(leftoverOrigin("c-9")).toBe("Deleted connection");
    expect(ownerShortId("connection-file:scope:abcdef0123456")).toBe("abcdef01");
  });

  it("names the Forget all count", () => {
    expect(forgetAllTitle(1)).toBe("Forget 1 unused saved secret entry?");
    expect(forgetAllTitle(3)).toBe("Forget 3 unused saved secret entries?");
  });
});
