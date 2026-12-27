import { describe, it, expect, afterEach } from "vitest";
import {
  tabHasLiveSession,
  tabHoldsSession,
  tabSessionLiveness,
  tabSessionActivity,
  takenOverBy,
  countLiveSessions,
  dirtyEditorTabs,
  type CloseSessionMaps,
  type LiveSessionMaps,
} from "./tabLiveSession";
import { TerminalTab } from "@/types/terminal";
import {
  connected,
  connecting,
  disconnected,
  evicted,
  reconnecting,
  idleReconnect,
} from "@/test/sessionLifecycleRegionTestHarness";
import { registerCommandMarkTracker, type CommandMarkTracker } from "@/services/commandMarks";

function makeTab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Terminal",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

const emptyMaps: CloseSessionMaps = {
  terminalExitedTabs: {},
  terminalSpawnErrors: {},
  sessions: {},
  startingConnects: {},
};

describe("tabHasLiveSession", () => {
  it("returns true for a live terminal tab", () => {
    expect(tabHasLiveSession(makeTab(), emptyMaps)).toBe(true);
  });

  it("returns false for non-terminal tabs", () => {
    expect(tabHasLiveSession(makeTab({ contentType: "editor" }), emptyMaps)).toBe(false);
    expect(tabHasLiveSession(makeTab({ contentType: "settings" }), emptyMaps)).toBe(false);
  });

  it("returns false when the session has exited", () => {
    expect(
      tabHasLiveSession(makeTab(), { ...emptyMaps, terminalExitedTabs: { "tab-1": true } })
    ).toBe(false);
  });

  it("returns false when the terminal failed to spawn", () => {
    expect(
      tabHasLiveSession(makeTab(), { ...emptyMaps, terminalSpawnErrors: { "tab-1": "boom" } })
    ).toBe(false);
  });

  it("returns false for a persistent-session-attached tab (closing only detaches)", () => {
    expect(tabHasLiveSession(makeTab({ persistentConnectionId: "conn-9" }), emptyMaps)).toBe(false);
  });
});

describe("countLiveSessions", () => {
  it("counts only the live terminal tabs", () => {
    const tabs = [
      makeTab({ id: "a" }),
      makeTab({ id: "b" }),
      makeTab({ id: "c", contentType: "editor" }),
      makeTab({ id: "d" }),
    ];
    const maps: CloseSessionMaps = {
      terminalExitedTabs: { d: true },
      terminalSpawnErrors: {},
      sessions: {},
      startingConnects: {},
    };
    expect(countLiveSessions(tabs, maps)).toBe(2);
  });

  it("returns 0 for an empty list", () => {
    expect(countLiveSessions([], emptyMaps)).toBe(0);
  });
});

const sshTab = (id: string) =>
  makeTab({ id, connectionType: "ssh", config: { type: "ssh", config: { host: "box" } } });
const agentTab = (id: string) =>
  makeTab({
    id,
    connectionType: "remote-session",
    config: { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
  });
const waiting = { phase: "waiting" as const, attempt: 1, delayMs: 30_000 };
const withSession = (id: string, life: CloseSessionMaps["sessions"][string]): CloseSessionMaps => ({
  ...emptyMaps,
  sessions: { [id]: life },
});

describe("tabSessionLiveness — the close rule (#8643)", () => {
  it("a connected session is live", () => {
    expect(tabSessionLiveness(sshTab("t"), withSession("t", connected()))).toBe("live");
  });

  it("a tab the region does not know yet is live (the safe default)", () => {
    expect(tabSessionLiveness(sshTab("t"), emptyMaps)).toBe("live");
  });

  it("a first connect still running is connecting, and ends nothing", () => {
    const maps = withSession("t", connecting());
    const dialing = { ...sshTab("t"), sessionId: null };
    expect(tabSessionLiveness(dialing, maps)).toBe("connecting");
    expect(tabHasLiveSession(dialing, maps)).toBe(false);
  });

  it("an agent tab still connecting ends nothing either", () => {
    const dialing = { ...agentTab("t"), sessionId: null };
    expect(tabHasLiveSession(dialing, withSession("t", connecting()))).toBe(false);
  });

  it("a connect still starting here is connecting, even with an earlier session's id (#5112)", () => {
    const maps = { ...withSession("t", connecting()), startingConnects: { t: "c-1" } };
    expect(tabSessionLiveness(sshTab("t"), maps)).toBe("connecting");
    expect(tabHasLiveSession(sshTab("t"), maps)).toBe(false);
  });

  // #9640: `create_connection` returned, the tab left `startingConnects` with
  // its `sessionId`, but the `session.connected` fold has not reached the
  // projected view yet. The session runs: every close path must ask.
  it.each([
    ["local", makeTab({ id: "t" })],
    ["ssh", sshTab("t")],
    ["agent", agentTab("t")],
  ])("a %s session with its id that still reads connecting is created, and ends", (_, tab) => {
    const maps = withSession("t", connecting());
    expect(tabSessionLiveness(tab, maps)).toBe("created");
    expect(tabHasLiveSession(tab, maps)).toBe(true);
    expect(countLiveSessions([tab], maps)).toBe(1);
  });

  it("a created session's activity is unknown: its marks are not settled (#9640)", () => {
    expect(tabSessionActivity("t", "created")).toEqual({ state: "unknown" });
  });

  it("a reconnecting SSH tab ends nothing", () => {
    const maps = withSession("t", reconnecting(waiting));
    expect(tabSessionLiveness(sshTab("t"), maps)).toBe("reconnecting");
    expect(tabHasLiveSession(sshTab("t"), maps)).toBe(false);
  });

  it("a reconnecting local shell ends nothing", () => {
    const maps = withSession("t", reconnecting({ phase: "connecting", attempt: 2, delayMs: 0 }));
    expect(tabSessionLiveness(makeTab({ id: "t" }), maps)).toBe("reconnecting");
  });

  it("a backoff loop counts as reconnecting whatever the status says", () => {
    const maps = withSession("t", { status: "connecting", reconnect: waiting });
    expect(tabSessionLiveness(sshTab("t"), maps)).toBe("reconnecting");
  });

  it("a reconnecting agent tab still holds a session: the shell may run on the agent", () => {
    const maps = withSession("t", reconnecting(idleReconnect(), "transport broke"));
    expect(tabSessionLiveness(agentTab("t"), maps)).toBe("agentReconnecting");
    expect(tabHasLiveSession(agentTab("t"), maps)).toBe(true);
  });

  it("an exited session ends nothing", () => {
    expect(tabSessionLiveness(sshTab("t"), withSession("t", disconnected()))).toBe("none");
    expect(tabSessionLiveness(sshTab("t"), { ...emptyMaps, terminalExitedTabs: { t: true } })).toBe(
      "none"
    );
  });

  it("a background session only detaches, even while reconnecting", () => {
    const tab = { ...agentTab("t"), persistentConnectionId: "pc" };
    expect(tabSessionLiveness(tab, withSession("t", reconnecting(waiting)))).toBe("none");
  });

  it("counts only the sessions a close would end", () => {
    const maps: CloseSessionMaps = {
      ...emptyMaps,
      sessions: {
        up: connected(),
        dialing: connecting(),
        ssh: reconnecting(waiting),
        agent: reconnecting(idleReconnect()),
        gone: disconnected(),
      },
    };
    const tabs = [
      sshTab("up"),
      { ...sshTab("dialing"), sessionId: null },
      sshTab("ssh"),
      agentTab("agent"),
      sshTab("gone"),
    ];
    expect(countLiveSessions(tabs, maps)).toBe(2);
  });
});

describe("tabSessionLiveness — taken-over sessions (#9027)", () => {
  it("a session another termiHub took over is taken over, and ends nothing", () => {
    const maps = withSession("t", evicted());
    expect(tabSessionLiveness(sshTab("t"), maps)).toBe("takenOver");
    expect(takenOverBy(sshTab("t"), maps)).toBe("desktop");
    expect(tabHasLiveSession(sshTab("t"), maps)).toBe(false);
  });

  it("a session another window took over is taken over, and ends nothing", () => {
    const maps: CloseSessionMaps = {
      ...withSession("t", connected()),
      isSessionWindowEvicted: (sid) => sid === "sess-t",
    };
    const tab = { ...sshTab("t"), sessionId: "sess-t" };
    expect(tabSessionLiveness(tab, maps)).toBe("takenOver");
    expect(takenOverBy(tab, maps)).toBe("window");
    expect(tabHasLiveSession(tab, maps)).toBe(false);
    // Another tab's session this window controls is still live.
    expect(tabSessionLiveness({ ...sshTab("u"), sessionId: "sess-u" }, maps)).toBe("live");
  });

  it("taken-over sessions are left out of the count", () => {
    const maps: CloseSessionMaps = {
      ...emptyMaps,
      sessions: { up: connected(), desk: evicted(), win: connected() },
      isSessionWindowEvicted: (sid) => sid === "sess-win",
    };
    const tabs = [sshTab("up"), sshTab("desk"), { ...sshTab("win"), sessionId: "sess-win" }];
    expect(countLiveSessions(tabs, maps)).toBe(1);
  });
});

describe("tabSessionActivity — no marks from before a drop (#8643)", () => {
  let unregister: (() => void) | undefined;
  afterEach(() => unregister?.());
  function shellRan(tabId: string, command: string) {
    const tracker = {
      commandActivity: () => ({ state: "running", command }),
    } as unknown as CommandMarkTracker;
    unregister = registerCommandMarkTracker(tabId, tracker);
  }

  it("a live session reports what its marks say", () => {
    shellRan("t", "tail");
    expect(tabSessionActivity("t", "live")).toEqual({ state: "running", command: "tail" });
  });

  it("a reconnecting agent session ignores the marks: unknown", () => {
    shellRan("t", "tail");
    expect(tabSessionActivity("t", "agentReconnecting")).toEqual({ state: "unknown" });
  });

  it.each(["reconnecting", "connecting", "none"] as const)(
    "a %s tab runs nothing, whatever the marks saw before",
    (liveness) => {
      shellRan("t", "tail");
      expect(tabSessionActivity("t", liveness)).toEqual({ state: "idle" });
    }
  );
});

describe("tabHoldsSession — the menus' Disconnect", () => {
  const maps: LiveSessionMaps = { terminalExitedTabs: { gone: true }, terminalSpawnErrors: {} };
  it("holds a session while connecting or reconnecting, so Disconnect can cancel it", () => {
    expect(tabHoldsSession(sshTab("t"), maps)).toBe(true);
  });
  it("holds none once exited or for a background session", () => {
    expect(tabHoldsSession(sshTab("gone"), maps)).toBe(false);
    expect(tabHoldsSession(makeTab({ persistentConnectionId: "pc" }), maps)).toBe(false);
  });
});

describe("dirtyEditorTabs", () => {
  it("keeps only tabs flagged in editorDirtyTabs, whatever their content type", () => {
    const tabs = [
      makeTab({ id: "a", contentType: "editor", sessionId: null }),
      makeTab({ id: "b", contentType: "connection-editor", sessionId: null }),
      makeTab({ id: "c" }),
      makeTab({ id: "d", contentType: "editor", sessionId: null }),
    ];
    const dirty = dirtyEditorTabs(tabs, { a: true, b: true, d: false });
    expect(dirty.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("returns nothing when no tab is dirty", () => {
    expect(dirtyEditorTabs([makeTab()], {})).toEqual([]);
  });
});
