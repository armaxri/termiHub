import { describe, it, expect } from "vitest";
import type { LeafPanel, PanelNode, TerminalTab } from "@/types/terminal";
import { persistentConnectionsInView } from "./sessionsInView";

/**
 * Which persistent sessions are in view (#7558): the status bar's background
 * chip counts only the ones that are not.
 */

function tab(id: string, persistentConnectionId?: string, sessionId?: string): TerminalTab {
  return {
    id,
    sessionId: sessionId ?? `sess-${id}`,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p",
    isActive: false,
    ...(persistentConnectionId ? { persistentConnectionId } : {}),
  } as TerminalTab;
}

function leaf(id: string, tabs: TerminalTab[], activeTabId: string | null): LeafPanel {
  return { type: "leaf", id, tabs, activeTabId };
}

function split(...children: PanelNode[]): PanelNode {
  return {
    type: "split",
    id: "split",
    direction: "horizontal",
    children,
    sizes: children.map(() => 100 / children.length),
  } as PanelNode;
}

const base = { zoomedTabId: null, sessionOwners: {}, windowLabel: "main", sessions: [] };

describe("persistentConnectionsInView (#7558)", () => {
  it("counts a persistent session shown as the front tab of a pane as in view", () => {
    const root = leaf("p1", [tab("t1", "conn-a"), tab("t2", "conn-b")], "t1");
    expect([...persistentConnectionsInView({ ...base, rootPanel: root })]).toEqual(["conn-a"]);
  });

  it("does not count a session whose tab sits behind another tab", () => {
    const root = leaf("p1", [tab("t1"), tab("t2", "conn-b")], "t1");
    expect(persistentConnectionsInView({ ...base, rootPanel: root }).size).toBe(0);
  });

  it("counts the front tab of every split pane", () => {
    const root = split(
      leaf("p1", [tab("t1", "conn-a")], "t1"),
      leaf("p2", [tab("t2", "conn-b"), tab("t3", "conn-c")], "t2")
    );
    expect([...persistentConnectionsInView({ ...base, rootPanel: root })].sort()).toEqual([
      "conn-a",
      "conn-b",
    ]);
  });

  it("counts only the zoomed tab while a tab is zoomed", () => {
    const root = split(
      leaf("p1", [tab("t1", "conn-a")], "t1"),
      leaf("p2", [tab("t2", "conn-b"), tab("t3", "conn-c")], "t2")
    );
    expect([
      ...persistentConnectionsInView({ ...base, rootPanel: root, zoomedTabId: "t3" }),
    ]).toEqual(["conn-c"]);
  });

  it("ignores a zoomed tab id that is no longer in the tree", () => {
    const root = leaf("p1", [tab("t1", "conn-a")], "t1");
    expect([
      ...persistentConnectionsInView({ ...base, rootPanel: root, zoomedTabId: "gone" }),
    ]).toEqual(["conn-a"]);
  });

  it("counts a session another window owns as in view there", () => {
    const root = leaf("p1", [tab("t1")], "t1");
    const inView = persistentConnectionsInView({
      ...base,
      rootPanel: root,
      sessionOwners: { "sess-a": "win-1", "sess-b": "main" },
      sessions: [
        { connectionId: "conn-a", sessionId: "sess-a" },
        { connectionId: "conn-b", sessionId: "sess-b" },
        { connectionId: "conn-c", sessionId: null },
      ],
    });
    expect([...inView]).toEqual(["conn-a"]);
  });

  it("leaves a session to this window while this window also shows it", () => {
    // A background tab here for a session another window claims: this
    // window's own tab is authoritative, as for transfers (#1964).
    const root = leaf("p1", [tab("t1"), tab("t2", "conn-a", "sess-a")], "t1");
    const inView = persistentConnectionsInView({
      ...base,
      rootPanel: root,
      sessionOwners: { "sess-a": "win-1" },
      sessions: [{ connectionId: "conn-a", sessionId: "sess-a" }],
    });
    expect(inView.size).toBe(0);
  });
});
