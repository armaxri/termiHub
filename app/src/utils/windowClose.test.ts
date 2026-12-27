import { describe, it, expect } from "vitest";
import {
  classifyWindowCloseSessions,
  windowCloseActivityLabel,
  windowCloseEndLabel,
  windowCloseIsAppWide,
  windowCloseRowDisconnects,
  windowCloseWords,
  windowCloseEndsOnlyIdleSessions,
  windowCloseRowOutcome,
  windowCloseWouldLoseData,
} from "./windowClose";
import type { TerminalTab } from "@/types/terminal";
import type { WindowCloseSessionRow } from "@/types/window";
import type { CommandActivity } from "@/services/commandMarks";
import { tabSessionLiveness, type TabSessionLiveness } from "@/utils/tabLiveSession";
import { connecting } from "@/test/sessionLifecycleRegionTestHarness";

/** Build a minimal terminal tab for classification tests. */
function tab(overrides: Partial<TerminalTab>): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "sess-1",
    title: "shell",
    connectionType: "local",
    contentType: "terminal",
    config: {} as TerminalTab["config"],
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

describe("classifyWindowCloseSessions (#1903)", () => {
  it("ignores tabs with no backend session", () => {
    const rows = classifyWindowCloseSessions([
      tab({ id: "t1", sessionId: null }),
      tab({ id: "t2", sessionId: "sess-2" }),
    ]);
    expect(rows.map((r) => r.tabId)).toEqual(["t2"]);
  });

  it("classifies a persistent tab as detach and a non-persistent tab as terminate", () => {
    const rows = classifyWindowCloseSessions([
      tab({ id: "t1", sessionId: "s1", persistentConnectionId: "conn-a" }),
      tab({ id: "t2", sessionId: "s2" }),
    ]);
    expect(rows.find((r) => r.tabId === "t1")?.outcome).toBe("detach");
    expect(rows.find((r) => r.tabId === "t2")?.outcome).toBe("terminate");
  });

  it("lists a tab whose connection is still starting as a starting terminate row (#5112)", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "t1", sessionId: null, title: "db-1", connectionType: "ssh" })],
      new Set(["t1"])
    );
    expect(rows).toEqual([
      {
        tabId: "t1",
        sessionId: null,
        title: "db-1",
        connectionType: "ssh",
        contentType: "terminal",
        starting: true,
        outcome: "terminate",
      },
    ]);
    expect(windowCloseWouldLoseData(rows)).toBe(true);
  });

  it("still ignores a tab with no session that is not starting (#5112)", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "t1", sessionId: null }), tab({ id: "t2", sessionId: null })],
      new Set(["t2"])
    );
    expect(rows.map((r) => r.tabId)).toEqual(["t2"]);
  });

  it("carries display fields (title, connection type, content type) for each row", () => {
    const [row] = classifyWindowCloseSessions([
      tab({ id: "t1", sessionId: "s1", title: "server-1", connectionType: "ssh" }),
    ]);
    expect(row).toMatchObject({
      tabId: "t1",
      sessionId: "s1",
      title: "server-1",
      connectionType: "ssh",
      contentType: "terminal",
    });
  });
});

describe("classifyWindowCloseSessions — the one close rule (#8643)", () => {
  const liveness: Record<string, TabSessionLiveness> = {
    up: "live",
    dropped: "reconnecting",
    agent: "agentReconnecting",
    dialing: "connecting",
    gone: "none",
  };
  const livenessOf = (t: TerminalTab) => liveness[t.id] ?? "live";
  const running = (): CommandActivity => ({ state: "running", command: "tail" });

  it("ends a live session with its activity and leaves a reconnecting link out", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "up", sessionId: "s-up" }), tab({ id: "dropped", sessionId: "s-dropped" })],
      new Set(),
      running,
      livenessOf
    );
    expect(rows.map((r) => [r.tabId, r.outcome, r.activity])).toEqual([
      ["up", "terminate", { state: "running", program: "tail" }],
    ]);
  });

  it("leaves a taken-over session out: it keeps running where it is controlled (#9027)", () => {
    const takenOver = (t: TerminalTab): TabSessionLiveness =>
      t.id === "desk" || t.id === "win" ? "takenOver" : "live";
    const rows = classifyWindowCloseSessions(
      [
        tab({ id: "up", sessionId: "s-up" }),
        tab({ id: "desk", sessionId: "s-desk" }),
        tab({ id: "win", sessionId: "s-win" }),
      ],
      new Set(),
      running,
      takenOver
    );
    expect(rows.map((r) => r.tabId)).toEqual(["up"]);
  });

  it("ends a reconnecting agent session with an unknown activity, not the stale marks", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "agent", sessionId: "s-agent" })],
      new Set(),
      running,
      livenessOf
    );
    expect(rows).toMatchObject([
      { tabId: "agent", outcome: "terminate", activity: { state: "unknown" } },
    ]);
  });

  it("lists a connect only as a starting row, and an exited session not at all", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "dialing", sessionId: "s-old" }), tab({ id: "gone", sessionId: "s-gone" })],
      new Set(["dialing", "gone"]),
      running,
      livenessOf
    );
    expect(rows).toMatchObject([{ tabId: "dialing", sessionId: null, starting: true }]);
  });

  it("a connect with no session that is not starting here ends nothing", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "dialing", sessionId: null })],
      new Set(),
      running,
      livenessOf
    );
    expect(rows).toEqual([]);
  });

  // #9636: `create_connection` returned, the tab left `startingConnects` and
  // holds its `sessionId`, but the `session.connected` fold has not reached the
  // projected view, which still reads `connecting`. A quit then ends the session.
  // The rows come from the shared close rule (#9640), as the store passes it.
  it.each(["local", "ssh", "remote-session"])(
    "lists a %s session whose projected lifecycle still reads connecting (#9636)",
    (connectionType) => {
      const shared = (t: TerminalTab) =>
        tabSessionLiveness(t, {
          terminalExitedTabs: {},
          terminalSpawnErrors: {},
          sessions: { dialing: connecting() },
          startingConnects: {},
        });
      const rows = classifyWindowCloseSessions(
        [tab({ id: "dialing", sessionId: "s-new", title: "box", connectionType })],
        new Set(),
        running,
        shared
      );
      expect(rows).toEqual([
        {
          tabId: "dialing",
          sessionId: "s-new",
          title: "box",
          connectionType,
          contentType: "terminal",
          outcome: "terminate",
          activity: { state: "unknown" },
        },
      ]);
      expect(windowCloseWouldLoseData(rows)).toBe(true);
      // Its activity is not known yet, so "only when a program runs" still asks.
      expect(windowCloseEndsOnlyIdleSessions(rows)).toBe(false);
    }
  );

  it("still detaches a background session", () => {
    const rows = classifyWindowCloseSessions(
      [tab({ id: "dropped", sessionId: "s1", persistentConnectionId: "pc" })],
      new Set(),
      running,
      livenessOf
    );
    expect(rows).toMatchObject([{ tabId: "dropped", outcome: "detach" }]);
  });

  it("counts only the sessions the close ends in the button label", () => {
    const rows = classifyWindowCloseSessions(
      ["up", "dropped", "agent", "gone"].map((id) => tab({ id, sessionId: `s-${id}` })),
      new Set(),
      running,
      livenessOf
    );
    const ended = rows.filter((r) => r.outcome === "terminate").length;
    expect(windowCloseEndLabel("close", ended, 0)).toBe("Close and end 2 sessions");
  });
});

describe("windowCloseWouldLoseData (#1903)", () => {
  it("is false when there are no sessions (empty window)", () => {
    expect(windowCloseWouldLoseData([])).toBe(false);
  });

  it("is false when every session detaches (all persistent)", () => {
    const rows = classifyWindowCloseSessions([
      tab({ id: "t1", sessionId: "s1", persistentConnectionId: "a" }),
      tab({ id: "t2", sessionId: "s2", persistentConnectionId: "b" }),
    ]);
    expect(windowCloseWouldLoseData(rows)).toBe(false);
  });

  it("is true when at least one session would be terminated", () => {
    const rows = classifyWindowCloseSessions([
      tab({ id: "t1", sessionId: "s1", persistentConnectionId: "a" }),
      tab({ id: "t2", sessionId: "s2" }),
    ]);
    expect(windowCloseWouldLoseData(rows)).toBe(true);
  });
});

describe("window close activity (#6805)", () => {
  const row = (
    title: string,
    activity?: WindowCloseSessionRow["activity"],
    extra: Partial<WindowCloseSessionRow> = {}
  ): WindowCloseSessionRow => ({
    tabId: title,
    sessionId: `s-${title}`,
    title,
    connectionType: "local",
    contentType: "terminal",
    outcome: "terminate",
    ...(activity ? { activity } : {}),
    ...extra,
  });

  it("labels a row by what runs in it", () => {
    expect(windowCloseActivityLabel(row("b", { state: "running", program: "make" }))).toBe(
      "running “make”"
    );
    expect(windowCloseActivityLabel(row("b", { state: "running", program: null }))).toBe(
      "running a program"
    );
    expect(windowCloseActivityLabel(row("a", { state: "idle" }))).toBe("idle");
    expect(windowCloseActivityLabel(row("u", { state: "unknown" }))).toBeNull();
  });

  it("ends only idle sessions when every ended one is known idle", () => {
    const idle = row("a", { state: "idle" });
    expect(
      windowCloseEndsOnlyIdleSessions([idle, row("d", undefined, { outcome: "detach" })])
    ).toBe(true);
    expect(windowCloseEndsOnlyIdleSessions([idle, row("u", { state: "unknown" })])).toBe(false);
    expect(
      windowCloseEndsOnlyIdleSessions([idle, row("r", { state: "running", program: null })])
    ).toBe(false);
    expect(
      windowCloseEndsOnlyIdleSessions([
        idle,
        row("s", undefined, { starting: true, sessionId: null }),
      ])
    ).toBe(false);
    expect(windowCloseEndsOnlyIdleSessions([row("d", undefined, { outcome: "detach" })])).toBe(
      false
    );
  });

  it("classifies the activity of sessions the close ends only", () => {
    const rows = classifyWindowCloseSessions(
      [
        tab({ id: "t1", sessionId: "s1" }),
        tab({ id: "t2", sessionId: "s2", persistentConnectionId: "p" }),
      ],
      new Set(),
      (id) => (id === "t1" ? { state: "running", command: "make" } : { state: "idle" })
    );
    expect(rows.map((r) => r.activity)).toEqual([{ state: "running", program: "make" }, undefined]);
  });
});

describe("window close wording (#6889)", () => {
  const row = (overrides: Partial<WindowCloseSessionRow>): WindowCloseSessionRow => ({
    tabId: "t",
    sessionId: "s",
    title: "t",
    connectionType: "local",
    contentType: "terminal",
    outcome: "terminate",
    ...overrides,
  });

  it("names everything the destructive button destroys", () => {
    expect(windowCloseEndLabel(false, 1, 2)).toBe("Close, end 1 session and discard 2 editors");
    expect(windowCloseEndLabel(true, 2, 1)).toBe("Quit, end 2 sessions and discard 1 editor");
    expect(windowCloseEndLabel(false, 2, 0)).toBe("Close and end 2 sessions");
    expect(windowCloseEndLabel(true, 0, 3)).toBe("Quit and discard 3 editors");
    expect(windowCloseEndLabel(false, 0, 0)).toBeNull();
  });

  it("counts the sessions that only disconnect apart from those that end (#9592)", () => {
    expect(windowCloseEndLabel("quit", 1, 0, false, 1)).toBe(
      "Quit, end 1 session and disconnect 1"
    );
    expect(windowCloseEndLabel("quit", 0, 0, false, 2)).toBe("Quit and disconnect 2 sessions");
    expect(windowCloseEndLabel("close", 0, 1, false, 1)).toBe(
      "Close, disconnect 1 session and discard 1 editor"
    );
    expect(windowCloseEndLabel("quit", 2, 1, false, 1)).toBe(
      "Quit, end 2 sessions, disconnect 1 and discard 1 editor"
    );
    expect(windowCloseEndLabel("restartToUpdate", 0, 0, false, 1)).toBe(
      "Restart and update, disconnect 1 session"
    );
  });

  it("knows which rows only disconnect (#9592)", () => {
    const row = (over: Partial<WindowCloseSessionRow>) => ({
      contentType: "remote-desktop" as const,
      outcome: "terminate" as const,
      ...over,
    });
    expect(windowCloseRowDisconnects(row({}))).toBe(true);
    expect(windowCloseRowDisconnects(row({ contentType: "file-browser" }))).toBe(true);
    expect(windowCloseRowDisconnects(row({ contentType: "terminal" }))).toBe(false);
    expect(windowCloseRowDisconnects(row({ starting: true }))).toBe(false);
    expect(windowCloseRowDisconnects(row({ outcome: "detach" }))).toBe(false);
  });

  it("words a restart termiHub starts like a quit, with its own verb (#8569)", () => {
    expect(windowCloseWords("restartToUpdate").title).toBe("Restart termiHub to update?");
    expect(windowCloseWords("restoreAndRestart").title).toBe("Restore and restart termiHub?");
    expect(windowCloseWords("quit").title).toBe("Quit termiHub?");
    expect(windowCloseWords(undefined).title).toBe("Close this window?");
    expect(windowCloseEndLabel("restartToUpdate", 1, 0)).toBe("Restart and update, end 1 session");
    expect(windowCloseEndLabel("restoreAndRestart", 1, 2)).toBe(
      "Restore and restart, end 1 session and discard 2 editors"
    );
    expect(windowCloseEndLabel("undoRestoreAndRestart", 0, 1)).toBe(
      "Undo and restart, discard 1 editor"
    );
    // Beside "Save all and restart" the plain verb leads, so the row fits (#9151).
    expect(windowCloseEndLabel("restartToUpdate", 2, 2, true)).toBe(
      "Restart, end 2 sessions and discard 2 editors"
    );
    expect(windowCloseEndLabel("quit", 1, 1, true)).toBe(
      "Quit, end 1 session and discard 1 editor"
    );
    expect(windowCloseEndLabel("quit", 2, 0)).toBe("Quit and end 2 sessions");
    expect(windowCloseIsAppWide("restartToUpdate")).toBe(true);
    expect(windowCloseIsAppWide("quit")).toBe(true);
    expect(windowCloseIsAppWide("close")).toBe(false);
    expect(windowCloseIsAppWide(undefined)).toBe(false);
  });

  it("says per row what closing does to it", () => {
    expect(windowCloseRowOutcome(row({ activity: { state: "running", program: "make" } }))).toBe(
      "Ends — running “make”"
    );
    expect(windowCloseRowOutcome(row({ activity: { state: "running", program: null } }))).toBe(
      "Ends — running a program"
    );
    expect(windowCloseRowOutcome(row({ activity: { state: "idle" } }))).toBe("Ends — idle prompt");
    expect(windowCloseRowOutcome(row({ activity: { state: "unknown" } }))).toBe("Ends");
    expect(windowCloseRowOutcome(row({}))).toBe("Ends");
    expect(windowCloseRowOutcome(row({ outcome: "detach" }))).toBe("Keeps in background");
  });
});
