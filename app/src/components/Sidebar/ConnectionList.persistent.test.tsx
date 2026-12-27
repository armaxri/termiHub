/**
 * Desktop-local persistent-session controls in the connection tree (#1881),
 * updated for the agents-only persistence marker rule (#2099).
 *
 * A saved connection whose type reports `capabilities.persistent === true`
 * still gets its state-dependent Start / Attach / Stop lifecycle controls
 * (inline + context menu) wired to the store's `startPersistentSession` /
 * `attachPersistentSession` / `stopPersistentSession` actions, keyed by the
 * plain connection id — the #1881 backend mechanism is unchanged.
 *
 * Per the #2099 maintainer decision, however, these desktop-local connections
 * (ssh/docker/wsl/serial/local) are multi-instance and die with the window, so
 * they carry NO persistence marker at all: no ∞, no hourglass, and no
 * persistence/run-state dot. The ∞ is reserved for agent persistent shells
 * (see AgentNode). A non-persistence-capable connection likewise shows none of
 * this and keeps the plain Connect affordance.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { TooltipProvider } from "@/components/ui";
import { treeRowActionSlots } from "@/test/treeRowActionSlots";
import { checkA11y } from "@/test/axe";
import type {
  SavedConnection,
  ConnectionTypeInfo,
  PersistentSessionEntry,
  RemoteAgentDefinition,
} from "@/types/connection";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(() => Promise.resolve()),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

const SSH_TYPE: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: { groups: [] },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: true },
};

const TELNET_TYPE: ConnectionTypeInfo = {
  typeId: "telnet",
  displayName: "Telnet",
  icon: "telnet",
  schema: { groups: [] },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const SSH_CONN: SavedConnection = {
  id: "ssh-1",
  name: "My SSH",
  folderId: null,
  config: { type: "ssh", config: { host: "example.com" } },
};

const TELNET_CONN: SavedConnection = {
  id: "tel-1",
  name: "My Telnet",
  folderId: null,
  config: { type: "telnet", config: { host: "example.com" } },
};

let container: HTMLDivElement;
let root: Root;

async function render(
  persistentSessions: Record<string, PersistentSessionEntry> = {},
  actionOverrides: Partial<{
    startPersistentSession: () => Promise<void>;
    attachPersistentSession: () => Promise<void>;
    stopPersistentSession: () => Promise<Error | null>;
  }> = {}
) {
  const initial = useAppStore.getInitialState();
  useAppStore.setState({
    ...initial,
    connectionTypes: [SSH_TYPE, TELNET_TYPE],
    persistentSessions,
    ...actionOverrides,
  });
  seedConnectionsRegion({ connections: [SSH_CONN, TELNET_CONN] });
  await act(async () => {
    root.render(
      React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(ConnectionList),
      })
    );
  });
  await flushAsync();
}

function q(testid: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testid}"]`);
}

/** Click an element rendered anywhere in the document (dialogs are portalled). */
function clickInDocument(testid: string) {
  act(() => {
    document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)!.click();
  });
}

/** Open the row's menu (right-click) and pick its Stop session item (#8148). */
async function stopFromMenu() {
  act(() => {
    q("connection-item-ssh-1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
  clickInDocument("context-connection-stop-persistent");
}

function dialogText(): string {
  return document.querySelector('[data-testid="confirm-stop-session-dialog"]')?.textContent ?? "";
}

function entry(state: PersistentSessionEntry["state"]): PersistentSessionEntry {
  return { connectionId: "ssh-1", sessionId: "sess-1", state, attachedTabIds: [] };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

setupConnectionsRegion();

describe("ConnectionList — desktop-local persistent controls", () => {
  it("shows NO persistence marker and NO state dot for a plain (desktop-local) connection", async () => {
    await render({ "ssh-1": entry("running") });
    // #2099: a plain SSH connection is multi-instance and dies with the window,
    // so it carries no persistence surfacing whatsoever.
    expect(q("persistent-badge-ssh-1")).toBeNull(); // no ∞
    expect(q("local-persistent-badge-ssh-1")).toBeNull(); // no hourglass
    expect(q("persistent-state-dot-ssh-1")).toBeNull(); // no state dot
    expect(container.textContent ?? "").not.toContain("∞");
    // Telnet (not persistence-capable) also shows nothing.
    expect(q("persistent-badge-tel-1")).toBeNull();
    expect(q("local-persistent-badge-tel-1")).toBeNull();
    expect(q("persistent-state-dot-tel-1")).toBeNull();
    // The non-persistent connection keeps the plain Connect affordance; the
    // persistence-capable one still hides it in favour of the lifecycle controls.
    expect(q("connection-connect-tel-1")).not.toBeNull();
    expect(q("connection-connect-ssh-1")).toBeNull();
  });

  it.each([
    ["stopped", {}, "persistent-start-ssh-1", "context-connection-start-persistent"],
    [
      "running",
      { "ssh-1": entry("running") },
      "persistent-attach-ssh-1",
      "context-connection-attach-persistent",
    ],
  ] as const)(
    "a %s background session's row action stays out of the tree's children (#9377)",
    async (_state, sessions, actionId, menuId) => {
      await render(sessions);
      // Pointer-only, as the row's "…": the tree owns only tree items.
      const action = q(actionId)!;
      expect(action.getAttribute("aria-hidden")).toBe("true");
      expect(action.tabIndex).toBe(-1);
      expect(await checkA11y(container)).toHaveNoViolations();
      // The keyboard's way to it: the row's menu (Shift+F10).
      act(() => {
        q("connection-item-ssh-1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      });
      await flushAsync();
      expect(document.querySelector(`[data-testid="${menuId}"]`)).not.toBeNull();
    }
  );

  it("shows Start when stopped and calls startPersistentSession", async () => {
    const startPersistentSession = vi.fn(() => Promise.resolve());
    await render({}, { startPersistentSession });

    expect(q("persistent-start-ssh-1")).not.toBeNull();
    expect(q("persistent-attach-ssh-1")).toBeNull();
    expect(q("persistent-stop-ssh-1")).toBeNull();

    act(() => {
      q("persistent-start-ssh-1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(startPersistentSession).toHaveBeenCalledWith("ssh-1");
  });

  it("shows only Attach when running, with Stop in the row's menu (#8148)", async () => {
    const attachPersistentSession = vi.fn(() => Promise.resolve());
    const stopPersistentSession = vi.fn(() => Promise.resolve(null));
    await render({ "ssh-1": entry("running") }, { attachPersistentSession, stopPersistentSession });

    expect(q("persistent-start-ssh-1")).toBeNull();
    expect(q("persistent-attach-ssh-1")).not.toBeNull();
    // One hover action: Stop is in the "…" with the rest (#8148).
    expect(q("persistent-stop-ssh-1")).toBeNull();

    act(() => {
      q("persistent-attach-ssh-1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(attachPersistentSession).toHaveBeenCalledWith("ssh-1");

    // Stop asks first: the session runs in the background (#5375).
    await stopFromMenu();
    expect(stopPersistentSession).not.toHaveBeenCalled();
    expect(dialogText()).toContain("Stop “My SSH”? It is running in the background and will end.");
    clickInDocument("confirm-stop-session-confirm");
    expect(stopPersistentSession).toHaveBeenCalledWith("ssh-1");
  });

  // #7270: a button holds no other. Each action is its own control beside the
  // row button, pointer-only: a tree owns only tree items, so the row menu (and,
  // on an agent, Enter on the row) takes it for the keyboard (#9377).
  it.each([
    ["stopped", {}, ["start"]],
    ["running", { "ssh-1": entry("running") }, ["attach"]],
  ] as const)(
    "keeps the %s row's actions beside the row button, each pointer-only (#9377)",
    async (_state, sessions, actions) => {
      await render(sessions);
      const rowEl = q("connection-item-ssh-1")!;
      expect(rowEl.querySelector("button")).toBeNull();
      for (const action of actions) {
        const button = q(`persistent-${action}-ssh-1`)!;
        expect(button.tagName).toBe("BUTTON");
        expect(button.parentElement!.closest("button")).toBeNull();
        expect(button.closest(".connection-tree__item-row")).toBe(rowEl.parentElement);
        // A tree owns only tree items: the row menu takes it (#9377).
        expect(button.tabIndex).toBe(-1);
        expect(button.getAttribute("aria-hidden")).toBe("true");
      }
      expect(container.querySelector("button button")).toBeNull();
    }
  );

  it("cancelling the Stop confirmation leaves the session running (#5375)", async () => {
    const stopPersistentSession = vi.fn(() => Promise.resolve(null));
    await render({ "ssh-1": entry("running") }, { stopPersistentSession });

    await stopFromMenu();
    clickInDocument("confirm-stop-session-cancel");

    expect(stopPersistentSession).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="confirm-stop-session-dialog"]')).toBeNull();
  });

  it("hides inline lifecycle buttons while transitioning and still shows no marker", async () => {
    await render({ "ssh-1": entry("starting") });
    expect(q("persistent-start-ssh-1")).toBeNull();
    expect(q("persistent-attach-ssh-1")).toBeNull();
    expect(q("persistent-stop-ssh-1")).toBeNull();
    // No persistence marker or dot ever renders on a desktop-local row (#2099).
    expect(q("local-persistent-badge-ssh-1")).toBeNull();
    expect(q("persistent-badge-ssh-1")).toBeNull();
    expect(q("persistent-state-dot-ssh-1")).toBeNull();
  });

  // #8115: a background session's row shows its actions in the one order every
  // tree row has (star, action, "…"), as a plain row does, and keeps its "…".
  it.each([
    ["stopped", {}],
    ["running", { "ssh-1": entry("running") }],
  ] as const)(
    "a %s background session's row keeps star, action, then the \u2026 (#8115)",
    async (_state, sessions) => {
      await render(sessions);
      expect(treeRowActionSlots(q("connection-item-ssh-1")!)).toEqual(["star", "action", "more"]);
      expect(treeRowActionSlots(q("connection-item-tel-1")!)).toEqual(["star", "action", "more"]);
    }
  );
});
