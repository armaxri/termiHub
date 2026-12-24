import { describe, it, expect } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { LeafPanel, PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import type { WorkspaceTabGroupDef } from "@/types/workspace";
import { buildTabGroupsFromWorkspace, captureAllTabGroups } from "./workspaceLayout";
import {
  buildKindTab,
  captureKindTab,
  emptyRestoreOutcome,
  withoutSecrets,
} from "./workspaceTabKinds";

const rdp = {
  id: "rdp-1",
  name: "Build box",
  config: { type: "rdp", config: { host: "build", username: "me", savePassword: true } },
} as unknown as SavedConnection;

const saved: SavedConnection[] = [rdp];

function tab(id: string, panelId: string, rest: Partial<TerminalTab>): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: { shell: "zsh" } },
    panelId,
    isActive: false,
    ...rest,
  };
}

function leafPanel(id: string, tabs: TerminalTab[], activeTabId: string): LeafPanel {
  return { type: "leaf", id, tabs, activeTabId };
}

/** A mixed desk: a shell left; RDP, a saved file and a colored ping right. */
function mixedDesk(): { root: PanelNode; colors: Record<string, string> } {
  const left = leafPanel("p-left", [tab("shell", "p-left", { title: "zsh" })], "shell");
  const right = leafPanel(
    "p-right",
    [
      tab("rd", "p-right", {
        title: "Build box",
        contentType: "remote-desktop",
        connectionType: "rdp",
        connectionId: "rdp-1",
        sessionId: "g-1",
        // The live config carries the resolved password; it must not be saved.
        config: { type: "rdp", config: { ...rdp.config.config, password: "hunter2" } },
      }),
      tab("ed", "p-right", {
        title: "notes.md",
        contentType: "editor",
        editorMeta: { filePath: "/home/me/notes.md", isRemote: false },
      }),
      tab("ping", "p-right", {
        title: "Ping build",
        contentType: "network-diagnostic",
        networkDiagnosticMeta: { tool: "ping", prefillHost: "build", hasRun: true },
      }),
    ],
    "ed"
  );
  return {
    root: { type: "split", id: "s", direction: "horizontal", children: [left, right] },
    colors: { ping: "#ff6b6b", shell: "#00aa00" },
  };
}

function groups(root: PanelNode): TabGroup[] {
  return [
    {
      id: "g1",
      name: "One",
      rootPanel: leafPanel("p0", [tab("t0", "p0", {})], "t0"),
      activePanelId: "p0",
    },
    { id: "g2", name: "Two", rootPanel: root, activePanelId: "p-right" },
  ];
}

describe("withoutSecrets", () => {
  it("drops secret strings at any depth and keeps everything else", () => {
    expect(
      withoutSecrets({
        host: "h",
        password: "p",
        savePassword: true,
        keyPassphrase: "k",
        jumpHosts: [{ host: "j", sshPassword: "x" }],
        apiToken: "t",
      })
    ).toEqual({ host: "h", savePassword: true, jumpHosts: [{ host: "j" }] });
  });
});

describe("captureKindTab", () => {
  it("saves a graphical tab by its saved connection, never its password", () => {
    const def = captureKindTab(tabOf("rd"), saved);
    expect(def).toEqual({ kind: "remote-desktop", title: "Build box", connectionRef: "rdp-1" });
    expect(JSON.stringify(def)).not.toContain("hunter2");
  });

  it("saves an unsaved connection inline without its secrets", () => {
    const def = captureKindTab(
      tab("fb", "p", {
        contentType: "file-browser",
        config: { type: "ftp", config: { host: "f", password: "pw" } },
      }),
      saved
    );
    expect(def?.inlineConfig).toEqual({ type: "ftp", config: { host: "f" } });
  });

  it("keeps an editor by path; an unsaved or remote buffer only by name", () => {
    expect(captureKindTab(tabOf("ed"), saved)?.editor).toEqual({ filePath: "/home/me/notes.md" });
    const scratch = tab("sc", "p", {
      title: "Output",
      contentType: "editor",
      editorMeta: { filePath: "out.txt", isRemote: false, scratch: true, scratchContent: "secret" },
    });
    const def = captureKindTab(scratch, saved);
    expect(def).toEqual({ kind: "editor", title: "Output", editor: { unsaved: true } });
    expect(JSON.stringify(def)).not.toContain("secret");
    const remote = tab("re", "p", {
      contentType: "editor",
      editorMeta: { filePath: "/etc/hosts", isRemote: true },
    });
    // No saved connection owns its session: named, not reopened (#7070).
    expect(captureKindTab(remote, saved)?.editor).toEqual({ remote: true });
  });

  it("does not save settings or other tool tabs", () => {
    expect(captureKindTab(tab("st", "p", { contentType: "settings" }), saved)).toBeNull();
  });
});

describe("buildKindTab", () => {
  it("restores a graphical tab idle, connecting when shown", () => {
    const built = buildKindTab({ kind: "remote-desktop", connectionRef: "rdp-1" }, saved);
    expect("tab" in built && built.tab).toMatchObject({
      contentType: "remote-desktop",
      title: "Build box",
      connectionId: "rdp-1",
      connectOnShow: true,
      sessionId: null,
    });
  });

  it("names what cannot come back", () => {
    for (const [def, reason] of [
      [{ kind: "editor", title: "Untitled", editor: { unsaved: true } }, "it was never saved"],
      [
        { kind: "editor", title: "hosts", editor: { remote: true } },
        "the file is on a remote session",
      ],
      [
        { kind: "remote-desktop", title: "Gone", connectionRef: "nope" },
        "its connection no longer exists",
      ],
      [{ kind: "hologram", title: "Future" }, "this version of termiHub cannot open it"],
    ] as const) {
      const built = buildKindTab(def, saved);
      expect("skipped" in built && built.skipped.reason).toBe(reason);
    }
  });

  it("marks only a never-saved buffer as losing its text (#8359)", () => {
    const lost = (def: Parameters<typeof buildKindTab>[0]) => {
      const built = buildKindTab(def, saved);
      return "skipped" in built && built.skipped.lostText === true;
    };
    expect(lost({ kind: "editor", title: "Untitled", editor: { unsaved: true } })).toBe(true);
    expect(lost({ kind: "editor", title: "hosts", editor: { remote: true } })).toBe(false);
    expect(lost({ kind: "remote-desktop", title: "Gone", connectionRef: "nope" })).toBe(false);
  });
});

describe("capture → build round trip (#7057)", () => {
  function roundTrip(): {
    defs: WorkspaceTabGroupDef[];
    built: TabGroup[];
    outcome: ReturnType<typeof emptyRestoreOutcome>;
  } {
    const { root, colors } = mixedDesk();
    const defs = captureAllTabGroups(groups(root), "g2", root, saved, {
      tabColors: colors,
      activePanelId: "p-right",
    });
    const outcome = emptyRestoreOutcome();
    const built = buildTabGroupsFromWorkspace(defs, saved, "zsh", undefined, outcome);
    return { defs, built, outcome };
  }

  it("brings back every kind, the shown tab, the focused panel and the shown group", () => {
    const { defs, built } = roundTrip();
    expect(defs.map((d) => d.active ?? false)).toEqual([false, true]);
    expect(defs[1].activePanelIndex).toBe(1);
    const group = built[1];
    expect(group.rootPanel.type).toBe("split");
    if (group.rootPanel.type !== "split") return;
    const right = group.rootPanel.children[1] as LeafPanel;
    expect(right.tabs.map((t) => t.contentType)).toEqual([
      "remote-desktop",
      "editor",
      "network-diagnostic",
    ]);
    expect(right.tabs[1].editorMeta).toEqual({ filePath: "/home/me/notes.md", isRemote: false });
    expect(right.tabs[2].networkDiagnosticMeta).toEqual({ tool: "ping", prefillHost: "build" });
    // The editor was shown in the right panel, which had focus.
    expect(right.activeTabId).toBe(right.tabs[1].id);
    expect(right.tabs[1].isActive).toBe(true);
    expect(group.activePanelId).toBe(right.id);
  });

  it("brings back tab colors under the new tab ids", () => {
    const { built, outcome } = roundTrip();
    const group = built[1];
    if (group.rootPanel.type !== "split") throw new Error("split expected");
    const [left, right] = group.rootPanel.children as LeafPanel[];
    expect(outcome.tabColors).toEqual({
      [left.tabs[0].id]: "#00aa00",
      [right.tabs[2].id]: "#ff6b6b",
    });
    expect(outcome.skipped).toEqual([]);
  });

  it("keeps the shown tab when a tab before it cannot come back", () => {
    const defs: WorkspaceTabGroupDef[] = [
      {
        name: "G",
        layout: {
          type: "leaf",
          activeTabIndex: 2,
          tabs: [
            { title: "zsh" },
            { kind: "editor", title: "Untitled", editor: { unsaved: true } },
            { kind: "network-tool", networkTool: { tool: "dns-lookup" } },
          ],
        },
      },
    ];
    const outcome = emptyRestoreOutcome();
    const [group] = buildTabGroupsFromWorkspace(defs, saved, "zsh", undefined, outcome);
    const leaf = group.rootPanel as LeafPanel;
    expect(leaf.tabs).toHaveLength(2);
    expect(leaf.activeTabId).toBe(leaf.tabs[1].id);
    expect(outcome.skipped).toEqual([
      { title: "Untitled", reason: "it was never saved", lostText: true },
    ]);
  });

  it("restores an old layout exactly as before", () => {
    const defs: WorkspaceTabGroupDef[] = [
      { name: "A", layout: { type: "leaf", tabs: [{ title: "one" }, { title: "two" }] } },
    ];
    const outcome = emptyRestoreOutcome();
    const [group] = buildTabGroupsFromWorkspace(defs, saved, "zsh", undefined, outcome);
    const leaf = group.rootPanel as LeafPanel;
    expect(leaf.tabs.map((t) => t.contentType)).toEqual(["terminal", "terminal"]);
    expect(leaf.activeTabId).toBe(leaf.tabs[0].id);
    expect(group.activePanelId).toBe(leaf.id);
    expect(outcome).toEqual(emptyRestoreOutcome());
  });
});

function tabOf(id: string): TerminalTab {
  const { root } = mixedDesk();
  if (root.type !== "split") throw new Error("split expected");
  const found = (root.children as LeafPanel[]).flatMap((l) => l.tabs).find((t) => t.id === id);
  if (!found) throw new Error(`no tab ${id}`);
  return found;
}

describe("pinned tabs (#7060)", () => {
  it("saves a pinned tab as pinned and brings it back pinned", () => {
    const left = leafPanel(
      "p-left",
      [
        tab("pin", "p-left", { title: "jump", pinned: true }),
        tab("plain", "p-left", { title: "zsh" }),
      ],
      "plain"
    );
    const defs = captureAllTabGroups(
      [{ id: "g", name: "G", rootPanel: left, activePanelId: "p-left" }],
      "g",
      left,
      saved,
      { activePanelId: "p-left" }
    );
    const layout = defs[0].layout;
    if (layout.type !== "leaf") throw new Error("leaf expected");
    expect(layout.tabs[0].pinned).toBe(true);
    // An unpinned tab writes no key, so older versions read the file unchanged.
    expect(layout.tabs[1]).not.toHaveProperty("pinned");

    const built = buildTabGroupsFromWorkspace(defs, saved, "zsh", undefined, emptyRestoreOutcome());
    const root = built[0].rootPanel as LeafPanel;
    expect(root.tabs.map((t) => [t.title, t.pinned ?? false])).toEqual([
      ["jump", true],
      ["zsh", false],
    ]);
  });

  it("loads a workspace saved before pinning with no tab pinned", () => {
    const defs: WorkspaceTabGroupDef[] = [
      { name: "Old", layout: { type: "leaf", tabs: [{ title: "zsh" }, { title: "bash" }] } },
    ];
    const built = buildTabGroupsFromWorkspace(defs, saved, "zsh", undefined, emptyRestoreOutcome());
    const root = built[0].rootPanel as LeafPanel;
    expect(root.tabs.some((t) => t.pinned)).toBe(false);
  });
});

describe("remote editor tabs (#7070)", () => {
  const ssh = {
    id: "ssh-1",
    name: "Prod",
    config: { type: "ssh", config: { host: "prod", username: "me" } },
  } as unknown as SavedConnection;
  const withSsh: SavedConnection[] = [rdp, ssh];

  const shell = tab("sh", "p-a", {
    title: "Prod",
    connectionType: "ssh",
    connectionId: "ssh-1",
    sessionId: "s-1",
    config: ssh.config,
  });
  const remote = tab("re", "p-b", {
    title: "app.conf",
    contentType: "editor",
    editorMeta: {
      filePath: "/etc/app.conf",
      isRemote: true,
      sessionBrowser: { sessionId: "s-1", connectionType: "ssh" },
      sessionKey: "session:sh",
    },
  });

  it("saves the connection of the tab owning its session and the remote path", () => {
    const def = captureKindTab(remote, withSsh, [shell, remote]);
    expect(def).toEqual({
      kind: "editor",
      title: "app.conf",
      connectionRef: "ssh-1",
      editor: { filePath: "/etc/app.conf", remote: true },
    });
  });

  it("prefers the connection the editor recorded, e.g. while it still waits", () => {
    const waiting = tab("re", "p", {
      contentType: "editor",
      editorMeta: { filePath: "/etc/app.conf", isRemote: true, connectionId: "ssh-1" },
    });
    expect(captureKindTab(waiting, withSsh)?.connectionRef).toBe("ssh-1");
  });

  it("names a remote file whose connection is not saved", () => {
    expect(captureKindTab(remote, saved, [shell, remote])?.editor).toEqual({ remote: true });
  });

  it("restores the tab waiting for its connection, without a session", () => {
    const built = buildKindTab(
      {
        kind: "editor",
        title: "app.conf",
        connectionRef: "ssh-1",
        editor: { filePath: "/etc/app.conf", remote: true },
      },
      withSsh
    );
    expect("tab" in built && built.tab).toMatchObject({
      contentType: "editor",
      title: "app.conf",
      sessionId: null,
      editorMeta: { filePath: "/etc/app.conf", isRemote: true, connectionId: "ssh-1" },
    });
    expect("tab" in built && built.tab.editorMeta?.sessionBrowser).toBeUndefined();
  });

  it("names the tab when its connection was deleted", () => {
    const built = buildKindTab(
      { kind: "editor", connectionRef: "gone", editor: { filePath: "/x/y.txt", remote: true } },
      withSsh
    );
    expect("skipped" in built && built.skipped).toEqual({
      title: "y.txt",
      reason: "its connection no longer exists",
    });
  });

  it("round-trips when the owning shell is in another group", () => {
    const groupsWithRemote: TabGroup[] = [
      {
        id: "g1",
        name: "Shells",
        rootPanel: leafPanel("p-a", [shell], "sh"),
        activePanelId: "p-a",
      },
      {
        id: "g2",
        name: "Files",
        rootPanel: leafPanel("p-b", [remote], "re"),
        activePanelId: "p-b",
      },
    ];
    const defs = captureAllTabGroups(
      groupsWithRemote,
      "g2",
      groupsWithRemote[1].rootPanel,
      withSsh
    );
    expect(JSON.stringify(defs)).not.toContain("s-1");
    const outcome = emptyRestoreOutcome();
    const built = buildTabGroupsFromWorkspace(defs, withSsh, "zsh", undefined, outcome);
    const leaf = built[1].rootPanel as LeafPanel;
    expect(leaf.tabs[0].editorMeta).toEqual({
      filePath: "/etc/app.conf",
      isRemote: true,
      connectionId: "ssh-1",
    });
    expect(outcome.skipped).toEqual([]);
  });
});
