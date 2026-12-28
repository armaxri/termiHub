import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Branch-coverage suite (#3027) for guard / focus-existing
 * branches in `appStore.ts` that the existing error-branch suites leave dark:
 *
 *  - `openTunnelEditorTab` / `openWorkspaceEditorTab`: the "an editor for this id
 *    is already open → focus it instead of opening a second" branch, plus the
 *    `Edit: <name>` title branch that only fires when the referenced tunnel /
 *    workspace exists. The zero-leaf no-op path is covered elsewhere
 *    (`appStore.openTabNoPanelGuards.test.ts`); these drive the populated tree.
 *  - `addTabGroupWithTab`: the unknown-source-panel and unknown-tab early
 *    returns (a stray drag id must never mint a new group).
 *  - `clearPendingScrollbackReplay`: the unknown-tab guard (a replay-clear for a
 *    tab that no longer exists must be a safe no-op, not a throw).
 *
 * These actions operate purely on the composed layout held in `appStore`, so the
 * suite needs no service mocks beyond the theme side-effect stub.
 */

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import { useAppStore } from "./appStore";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import type { TerminalTab } from "@/types/terminal";
import type { TunnelConfig } from "@/types/tunnel";
import type { WorkspaceSummary } from "@/types/workspace";

function makeTunnel(id: string, name: string): TunnelConfig {
  return {
    id,
    name,
    sshConnectionId: "conn-1",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

function workspaceSummary(id: string, name: string): WorkspaceSummary {
  return { id, name, connectionCount: 0 };
}

/** Every live tab across the composed layout. */
function allTabs(): TerminalTab[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((leaf) => leaf.tabs);
}

/** The single leaf id of the default single-panel layout. */
function activeLeafId(): string {
  return getAllLeaves(layoutState().rootPanel)[0].id;
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
});

describe("appStore — openTunnelEditorTab focus-existing / title branches", () => {
  it("titles the tab by the tunnel's name alone, Settings or Activity (#6248)", () => {
    useAppStore.setState({ tunnels: [makeTunnel("tun-1", "My Tunnel")] });

    useAppStore.getState().openTunnelEditorTab("tun-1");

    const editors = allTabs().filter(
      (t) => t.contentType === "tunnel-editor" && t.tunnelEditorMeta?.tunnelId === "tun-1"
    );
    expect(editors).toHaveLength(1);
    expect(editors[0].title).toBe("My Tunnel");
  });

  it("focuses the already-open editor instead of opening a second tab", () => {
    useAppStore.setState({ tunnels: [makeTunnel("tun-1", "My Tunnel")] });

    useAppStore.getState().openTunnelEditorTab("tun-1");
    const firstId = allTabs().find((t) => t.contentType === "tunnel-editor")?.id;

    // A second request for the same tunnel must re-focus, not duplicate.
    useAppStore.getState().openTunnelEditorTab("tun-1");

    const editors = allTabs().filter((t) => t.contentType === "tunnel-editor");
    expect(editors).toHaveLength(1);
    expect(editors[0].id).toBe(firstId);
    // The re-focused tab is the active tab of its leaf.
    const leaf = getAllLeaves(layoutState().rootPanel).find((l) =>
      l.tabs.some((t) => t.id === firstId)
    );
    expect(leaf?.activeTabId).toBe(firstId);
    expect(leaf?.tabs.find((t) => t.id === firstId)?.isActive).toBe(true);
  });
});

describe("appStore — openServerEditorTab (#6028)", () => {
  const editors = () => allTabs().filter((t) => t.contentType === "server-editor");

  it("titles the tab like its server, and has one tab per server and kind", () => {
    const server = { id: "srv-1", name: "Docs" } as EmbeddedServerConfig;
    useAppStore.setState({ embeddedServers: [server] });
    const open = useAppStore.getState().openServerEditorTab;
    open("srv-1");
    open(null, { serverType: "ftp" });
    open(null, { serverType: "tftp" });
    open(null, { copyOf: "srv-1" });
    expect(editors().map((t) => [t.title, t.serverEditorMeta])).toEqual([
      ["Docs", { serverId: "srv-1" }],
      ["New file server", { serverId: null, serverType: "ftp" }],
      ["New file server", { serverId: null, serverType: "tftp" }],
      ["New file server", { serverId: null, copyOf: "srv-1" }],
    ]);
    open("srv-1");
    open(null, { serverType: "ftp" });
    open(null, { copyOf: "srv-1" });
    expect(editors()).toHaveLength(4);
    open("srv-2");
    open(null, { copyOf: "srv-2" });
    expect(editors()).toHaveLength(6);
    open(null, { serverType: "ftp" });
    const ftp = editors()[1];
    const leaf = getAllLeaves(layoutState().rootPanel).find((l) => l.tabs.includes(ftp));
    expect(leaf?.activeTabId).toBe(ftp.id);
    expect(leaf?.tabs.filter((t) => t.isActive)).toEqual([ftp]);
  });

  it("has one tab per shared folder (slice 12)", () => {
    const open = useAppStore.getState().openServerEditorTab;
    open(null, { serverType: "http", folder: "/a" });
    open(null, { serverType: "http", folder: "/b" });
    open(null, { serverType: "http", folder: "/a" });
    expect(editors().map((t) => t.serverEditorMeta)).toEqual([
      { serverId: null, serverType: "http", folder: "/a" },
      { serverId: null, serverType: "http", folder: "/b" },
    ]);
  });

  it("carries the Services folder it was made from, one tab per folder (#9823)", () => {
    const open = useAppStore.getState().openServerEditorTab;
    open(null, { serverType: "http", folderId: "f1" });
    open(null, { serverType: "http", folderId: "f2" });
    open(null, { serverType: "http", folderId: "f1" });
    open("srv-1", { folderId: "f1" });
    expect(editors().map((t) => t.serverEditorMeta)).toEqual([
      { serverId: null, serverType: "http", folderId: "f1" },
      { serverId: null, serverType: "http", folderId: "f2" },
      { serverId: "srv-1" },
    ]);
  });

  it("a saved server's tab has no kind of its own", () => {
    useAppStore.getState().openServerEditorTab("gone", { serverType: "ftp", copyOf: "x" });
    expect(editors()[0].serverEditorMeta).toEqual({ serverId: "gone" });
  });
});

describe("appStore — openTunnelEditorTab connection prefill", () => {
  function editorMetas() {
    return allTabs()
      .filter((t) => t.contentType === "tunnel-editor")
      .map((t) => t.tunnelEditorMeta);
  }

  it("carries the type the New menu asked for, and reuses only its tab (#6028)", () => {
    const open = useAppStore.getState().openTunnelEditorTab;
    open(null, { tunnelType: "remote" });
    open(null, { tunnelType: "remote" });
    open(null, { tunnelType: "dynamic" });
    open(null);
    expect(editorMetas()).toEqual([
      { tunnelId: null, tunnelType: "remote" },
      { tunnelId: null, tunnelType: "dynamic" },
      { tunnelId: null },
    ]);
    // An existing tunnel has its own.
    open("tun-9", { tunnelType: "remote" });
    expect(editorMetas()[3]).toEqual({ tunnelId: "tun-9" });
  });

  it("carries the Services folder it was made from, one tab per folder (#9823)", () => {
    const open = useAppStore.getState().openTunnelEditorTab;
    open(null, { tunnelType: "local", folderId: "f1" });
    open(null, { tunnelType: "local", folderId: "f2" });
    open(null, { tunnelType: "local", folderId: "f1" });
    open("tun-9", { folderId: "f1" });
    expect(editorMetas()).toEqual([
      { tunnelId: null, tunnelType: "local", folderId: "f1" },
      { tunnelId: null, tunnelType: "local", folderId: "f2" },
      { tunnelId: "tun-9" },
    ]);
  });

  it("carries the connection on a new-tunnel editor and reuses only a matching tab", () => {
    const open = useAppStore.getState().openTunnelEditorTab;
    open(null, { sshConnectionId: "conn-1" });
    expect(editorMetas()).toEqual([{ tunnelId: null, sshConnectionId: "conn-1" }]);

    // The same prefill focuses the existing tab rather than opening another.
    open(null, { sshConnectionId: "conn-1" });
    expect(editorMetas()).toHaveLength(1);

    // A plain "New Tunnel" is a different editor.
    open(null);
    expect(editorMetas()).toEqual([
      { tunnelId: null, sshConnectionId: "conn-1" },
      { tunnelId: null },
    ]);
  });

  it("ignores the prefill when editing an existing tunnel", () => {
    useAppStore.setState({ tunnels: [makeTunnel("tun-1", "My Tunnel")] });
    useAppStore.getState().openTunnelEditorTab("tun-1", { sshConnectionId: "conn-9" });
    expect(editorMetas()).toEqual([{ tunnelId: "tun-1" }]);
  });
});

describe("appStore — openWorkspaceEditorTab focus-existing / title branches", () => {
  it("titles the tab 'Edit: <name>' when the referenced workspace exists", () => {
    useAppStore.setState({ workspaces: [workspaceSummary("ws-1", "Prod")] });

    useAppStore.getState().openWorkspaceEditorTab("ws-1");

    const editors = allTabs().filter(
      (t) => t.contentType === "workspace-editor" && t.workspaceEditorMeta?.workspaceId === "ws-1"
    );
    expect(editors).toHaveLength(1);
    expect(editors[0].title).toBe("Edit: Prod");
  });

  it("focuses the already-open editor instead of opening a second tab", () => {
    useAppStore.setState({ workspaces: [workspaceSummary("ws-1", "Prod")] });

    useAppStore.getState().openWorkspaceEditorTab("ws-1");
    const firstId = allTabs().find((t) => t.contentType === "workspace-editor")?.id;

    useAppStore.getState().openWorkspaceEditorTab("ws-1");

    const editors = allTabs().filter((t) => t.contentType === "workspace-editor");
    expect(editors).toHaveLength(1);
    expect(editors[0].id).toBe(firstId);
    const leaf = getAllLeaves(layoutState().rootPanel).find((l) =>
      l.tabs.some((t) => t.id === firstId)
    );
    expect(leaf?.activeTabId).toBe(firstId);
  });
});

describe("appStore — editor focus requests (#6757)", () => {
  const field = "defaultWorkingDirectory" as const;

  it("a new workspace editor carries the focus request", () => {
    useAppStore.getState().openWorkspaceEditorTab("ws-1", { field, nonce: 1 });
    const editor = allTabs().find((t) => t.contentType === "workspace-editor");
    expect(editor?.workspaceEditorMeta).toEqual({
      workspaceId: "ws-1",
      focusRequest: { field, nonce: 1 },
    });
  });

  it("an already-open workspace editor gets the new request, in the tab map too", () => {
    useAppStore.getState().openWorkspaceEditorTab("ws-1");
    useAppStore.getState().openWorkspaceEditorTab("ws-1", { field, nonce: 2 });
    const editors = allTabs().filter((t) => t.contentType === "workspace-editor");
    expect(editors).toHaveLength(1);
    expect(editors[0].workspaceEditorMeta?.focusRequest).toEqual({ field, nonce: 2 });
    expect(useAppStore.getState().tabContent[editors[0].id]?.workspaceEditorMeta).toEqual({
      workspaceId: "ws-1",
      focusRequest: { field, nonce: 2 },
    });
  });

  it("an agent definition editor carries the focus request, new or open", () => {
    const request = { field: "startingDirectory", nonce: 3 };
    useAppStore.getState().openAgentDefinitionEditorTab("agent-1", "def-1", undefined, request);
    const editor = () => allTabs().filter((t) => t.contentType === "connection-editor");
    expect(editor()[0].connectionEditorMeta?.focusRequest).toEqual(request);

    const again = { field: "startingDirectory", nonce: 4 };
    useAppStore.getState().openAgentDefinitionEditorTab("agent-1", "def-1", undefined, again);
    expect(editor()).toHaveLength(1);
    expect(editor()[0].connectionEditorMeta?.focusRequest).toEqual(again);
  });
});

describe("appStore — addTabGroupWithTab guards", () => {
  it("is a no-op when the source panel does not exist (no new group)", () => {
    const before = layoutState().tabGroups.length;

    useAppStore.getState().addTabGroupWithTab("any-tab", "ghost-panel");

    expect(layoutState().tabGroups).toHaveLength(before);
  });

  it("is a no-op when the tab is not in the source panel (no new group)", () => {
    const before = layoutState().tabGroups.length;

    // The active leaf exists but is empty, so the tab id resolves to nothing.
    useAppStore.getState().addTabGroupWithTab("ghost-tab", activeLeafId());

    expect(layoutState().tabGroups).toHaveLength(before);
  });
});

describe("appStore — clearPendingScrollbackReplay unknown-tab guard", () => {
  it("is a safe no-op for a tab that no longer exists", () => {
    const before = { ...useAppStore.getState().tabContent };

    expect(() => useAppStore.getState().clearPendingScrollbackReplay("ghost-tab")).not.toThrow();

    expect(useAppStore.getState().tabContent).toEqual(before);
  });
});

describe("appStore — renameTab unknown-tab guard", () => {
  it("is a safe no-op for a tab that no longer exists", () => {
    const before = { ...useAppStore.getState().tabContent };

    expect(() => useAppStore.getState().renameTab("ghost-tab", "New Name")).not.toThrow();

    expect(useAppStore.getState().tabContent).toEqual(before);
  });
});

describe("appStore — setTabColor set / clear branches", () => {
  it("sets a color and then clears it when passed null", () => {
    useAppStore.getState().setTabColor("tab-1", "#ff0000");
    expect(useAppStore.getState().tabColors["tab-1"]).toBe("#ff0000");

    // A null color removes the entry (the omitKey branch) rather than storing null.
    useAppStore.getState().setTabColor("tab-1", null);
    expect(useAppStore.getState().tabColors["tab-1"]).toBeUndefined();
  });
});

describe("appStore — moveTabToGroup same-group guard", () => {
  it("is a no-op when the target group is already the active group", () => {
    const activeGroup = layoutState().activeTabGroupId;
    const before = layoutState().rootPanel;

    useAppStore.getState().moveTabToGroup("any-tab", activeLeafId(), activeGroup);

    expect(layoutState().rootPanel).toEqual(before);
  });
});

describe("appStore — openTunnelEditorTab title for an unknown tunnel id", () => {
  it("titles a brand-new editor 'New tunnel' when the id resolves to no tunnel", () => {
    // No tunnels seeded, so the id matches nothing → the `if (tunnel)` false arm.
    useAppStore.getState().openTunnelEditorTab("missing-tunnel");

    const editor = allTabs().find((t) => t.contentType === "tunnel-editor");
    expect(editor?.title).toBe("New tunnel");
  });
});
