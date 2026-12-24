import { describe, it, expect } from "vitest";
import { PLUGIN_EXIT_HEADINGS, type PluginExitKind } from "@/components/Terminal/pluginExitCopy";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import {
  deriveTabEndKind,
  deriveTabMark,
  deriveTabStatus,
  deriveTabStatusLabel,
  remoteDesktopTabEndKind,
  remoteDesktopTabStatus,
  type TabStatusMaps,
} from "./tabStatus";

/** Build a maps object with all lifecycle records empty, then override selectively. */
function makeMaps(overrides: Partial<TabStatusMaps> = {}): TabStatusMaps {
  return {
    terminalConnecting: {},
    terminalReconnectingTabs: {},
    terminalSpawnErrors: {},
    terminalDisconnectErrors: {},
    terminalExitedTabs: {},
    ...overrides,
  };
}

describe("deriveTabStatus", () => {
  it("returns 'connecting' while a terminal is spawning", () => {
    const maps = makeMaps({ terminalConnecting: { a: true } });
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
  });

  it("returns 'connecting' while a terminal is reconnecting", () => {
    const maps = makeMaps({ terminalReconnectingTabs: { a: true } });
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
  });

  it("returns 'failed' when the terminal has a spawn error", () => {
    const maps = makeMaps({ terminalSpawnErrors: { a: "boom" } });
    expect(deriveTabStatus(maps, "a")).toBe("failed");
  });

  it("returns 'failed' when the terminal has a disconnect error", () => {
    const maps = makeMaps({ terminalDisconnectErrors: { a: "dropped" } });
    expect(deriveTabStatus(maps, "a")).toBe("failed");
  });

  it("returns 'failed' when the session's plugin process failed (#8286)", () => {
    // A plugin crash ends the session, so the tab is exited too; it still shows
    // the failed mark its crash strip draws, not an ended session's mark.
    const maps = makeMaps({
      terminalExitedTabs: { a: true, b: true },
      terminalProcessExited: { a: true, b: true },
      terminalPluginExits: { a: "crashed" },
    });
    expect(deriveTabStatus(maps, "a")).toBe("failed");
    expect(deriveTabEndKind(maps, "a")).toBeUndefined();
    // A plugin session that ended without a plugin failure keeps its calm mark.
    expect(deriveTabStatus(maps, "b")).toBe("exited");
  });

  it("returns 'evicted' when another desktop took the session over", () => {
    // Evicted wins over every other flag: the session is alive but not ours, so it
    // must never read as connected (and input fan-out must skip it).
    const maps = makeMaps({
      terminalEvicted: { a: true },
      terminalConnecting: { a: true },
      terminalExitedTabs: { a: true },
    });
    expect(deriveTabStatus(maps, "a")).toBe("evicted");
    expect(deriveTabStatus(makeMaps({ terminalEvicted: { b: true } }), "a")).toBe("connected");
  });

  it("returns 'disconnected' when the terminal session has exited without an error", () => {
    const maps = makeMaps({ terminalExitedTabs: { a: true } });
    expect(deriveTabStatus(maps, "a")).toBe("disconnected");
  });

  it("returns 'exited' when the session's process exited on its own (#5955)", () => {
    const maps = makeMaps({
      terminalExitedTabs: { a: true, b: true },
      terminalProcessExited: { a: true },
    });
    expect(deriveTabStatus(maps, "a")).toBe("exited");
    expect(deriveTabStatus(maps, "b")).toBe("disconnected");
    // A live tab never reads as exited, whatever the map says.
    expect(deriveTabStatus(makeMaps({ terminalProcessExited: { a: true } }), "a")).toBe(
      "connected"
    );
  });

  it("returns 'disconnected' when the live agent session is lost (#2524)", () => {
    // #2512 session-lost: the transport came back but the live session could not
    // be recovered. The dot must never stay green — regression for #2524 bug 2.
    const maps = makeMaps({ terminalSessionLost: { a: true } });
    expect(deriveTabStatus(maps, "a")).toBe("disconnected");
  });

  it("treats session-lost as terminal — it wins over an in-flight connecting flag (#2524)", () => {
    // The region can report `sessionLost` while a stale connecting flag lingers
    // (settleSessionLost has not folded yet). Session-lost is terminal, so the
    // dot must show disconnected rather than a green-adjacent connecting pulse.
    const maps = makeMaps({
      terminalSessionLost: { a: true },
      terminalConnecting: { a: true },
    });
    expect(deriveTabStatus(maps, "a")).toBe("disconnected");
  });

  it("returns 'connected' when no lifecycle flags are set", () => {
    const maps = makeMaps();
    expect(deriveTabStatus(maps, "a")).toBe("connected");
  });

  it("prioritises 'connecting' over other flags (retry/reconnect in-flight)", () => {
    const maps = makeMaps({
      terminalConnecting: { a: true },
      terminalExitedTabs: { a: true },
      terminalSpawnErrors: { a: "boom" },
    });
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
  });

  it("prioritises 'failed' over a bare 'disconnected' flag", () => {
    const maps = makeMaps({
      terminalExitedTabs: { a: true },
      terminalDisconnectErrors: { a: "dropped" },
    });
    expect(deriveTabStatus(maps, "a")).toBe("failed");
  });

  it("keys strictly by tab id — an unrelated tab's flags do not leak", () => {
    const maps = makeMaps({ terminalConnecting: { other: true } });
    expect(deriveTabStatus(maps, "a")).toBe("connected");
  });

  describe("waiting for the shell's first prompt (#5891)", () => {
    const awaiting = { terminalAwaitingFirstPrompt: { a: true } };

    it("is 'starting' while a live shell has not sent its first prompt mark", () => {
      expect(deriveTabStatus(makeMaps(awaiting), "a")).toBe("starting");
    });

    it("is 'connected' once the wait ends or when the map is absent", () => {
      expect(deriveTabStatus(makeMaps({ terminalAwaitingFirstPrompt: {} }), "a")).toBe("connected");
      expect(deriveTabStatus(makeMaps(), "a")).toBe("connected");
    });

    it("loses to every lifecycle flag", () => {
      expect(deriveTabStatus(makeMaps({ ...awaiting, terminalConnecting: { a: true } }), "a")).toBe(
        "connecting"
      );
      expect(deriveTabStatus(makeMaps({ ...awaiting, terminalSpawnErrors: { a: "x" } }), "a")).toBe(
        "failed"
      );
      expect(deriveTabStatus(makeMaps({ ...awaiting, terminalExitedTabs: { a: true } }), "a")).toBe(
        "disconnected"
      );
      expect(deriveTabStatus(makeMaps({ ...awaiting, terminalEvicted: { a: true } }), "a")).toBe(
        "evicted"
      );
    });
  });
});

describe("remoteDesktopTabStatus (#7112)", () => {
  it.each([
    ["connecting", "connecting"],
    ["authenticating", "connecting"],
    ["active", "connected"],
    ["resizing", "connected"],
    // A reconnecting desktop spins like a reconnecting terminal.
    ["reconnecting", "connecting"],
    ["connectFailed", "failed"],
    ["authFailed", "failed"],
    ["disconnected", "disconnected"],
    ["serverClosed", "disconnected"],
    ["closed", "disconnected"],
  ] as const)("marks a %s session with the %s dot", (state, dot) => {
    expect(remoteDesktopTabStatus(state)).toBe(dot);
  });

  it("draws no mark before the pane reports a state", () => {
    expect(remoteDesktopTabStatus(undefined)).toBeUndefined();
  });
});

describe("deriveTabEndKind (#8279)", () => {
  it("has no end kind while the session has not ended", () => {
    expect(deriveTabEndKind(makeMaps(), "t1")).toBeUndefined();
    expect(deriveTabEndKind(makeMaps({ terminalConnecting: { t1: true } }), "t1")).toBeUndefined();
  });

  it("takes the kind the session-end notice names", () => {
    const maps = makeMaps({
      terminalExitedTabs: { a: true, b: true },
      terminalProcessExited: { b: true },
      terminalEndKinds: { a: "user", b: "ended" },
    });
    expect(deriveTabEndKind(maps, "a")).toBe("user");
    expect(deriveTabEndKind(maps, "b")).toBe("ended");
  });

  it("reads a lost session and an end with no known cause as a dropped link", () => {
    const lost = makeMaps({
      terminalSessionLost: { t1: true },
      terminalEndKinds: { t1: "user" },
    });
    expect(deriveTabEndKind(lost, "t1")).toBe("link");
    expect(deriveTabEndKind(makeMaps({ terminalExitedTabs: { t1: true } }), "t1")).toBe("link");
  });

  it("reads a process exit with no recorded kind as an exit", () => {
    const maps = makeMaps({
      terminalExitedTabs: { t1: true },
      terminalProcessExited: { t1: true },
    });
    expect(deriveTabEndKind(maps, "t1")).toBe("exited");
  });
});

describe("remoteDesktopTabEndKind (#8279)", () => {
  it.each([
    ["disconnected", "link"],
    ["closed", "user"],
    ["serverClosed", "ended"],
  ] as const)("names a %s desktop's end %s, as a terminal would", (state, kind) => {
    expect(remoteDesktopTabEndKind(state)).toBe(kind);
  });

  it.each(["active", "reconnecting", "connectFailed", "authFailed"] as const)(
    "has no end kind while %s",
    (state) => {
      expect(remoteDesktopTabEndKind(state)).toBeUndefined();
    }
  );

  it("has no end kind before the pane reports a state", () => {
    expect(remoteDesktopTabEndKind(undefined)).toBeUndefined();
  });
});

describe("deriveTabStatusLabel (#8288)", () => {
  /** A tab whose plugin process failed: the session ended, so it is exited too. */
  function crashed(kind: PluginExitKind, overrides: Partial<TabStatusMaps> = {}) {
    return makeMaps({
      terminalExitedTabs: { a: true },
      terminalProcessExited: { a: true },
      terminalPluginExits: { a: kind },
      ...overrides,
    });
  }

  it.each([
    ["crashed", "The plugin stopped unexpectedly"],
    ["notResponding", "The plugin stopped responding"],
    ["outOfMemory", "The plugin used too much memory"],
    ["invalidData", "The plugin sent invalid data"],
  ] as const)("names a %s plugin's mark by its crash strip's heading", (kind, heading) => {
    const maps = crashed(kind);
    expect(deriveTabStatusLabel(maps, "a")).toBe(heading);
    expect(deriveTabStatusLabel(maps, "a")).toBe(PLUGIN_EXIT_HEADINGS[kind]);
    expect(deriveTabStatusLabel(maps, "a")).not.toBe(STATUS_LABELS.failed);
    expect(deriveTabMark(maps, "a")).toEqual({
      status: "failed",
      endKind: undefined,
      label: heading,
    });
  });

  it("keeps the status's word for a tab whose plugin did not fail", () => {
    expect(deriveTabStatusLabel(makeMaps(), "a")).toBeUndefined();
    expect(deriveTabStatusLabel(makeMaps({ terminalSpawnErrors: { a: "boom" } }), "a")).toBe(
      undefined
    );
    expect(deriveTabMark(makeMaps(), "a").label).toBeUndefined();
  });

  it("reads a failed restart of a crashed plugin's tab as a failed connection", () => {
    const maps = crashed("crashed", { terminalSpawnErrors: { a: "spawn failed" } });
    expect(deriveTabStatus(maps, "a")).toBe("failed");
    expect(deriveTabStatusLabel(maps, "a")).toBeUndefined();
  });

  it("names a failed session whose plugin failed by the crash strip, as its pane does", () => {
    // The pane shows the plugin strip over a recorded disconnect error too.
    const maps = crashed("outOfMemory", { terminalDisconnectErrors: { a: "dropped" } });
    expect(deriveTabStatusLabel(maps, "a")).toBe("The plugin used too much memory");
  });

  it("does not name a reconnecting tab by a stale plugin exit", () => {
    const maps = crashed("crashed", { terminalReconnectingTabs: { a: true } });
    // It reads as reconnecting, as its strip does (#8496).
    expect(deriveTabStatusLabel(maps, "a")).toBe("Reconnecting");
  });
});

describe("deriveTabStatusLabel — reconnecting (#8496)", () => {
  it("names a reconnecting tab Reconnecting, as its strip does", () => {
    const maps = makeMaps({ terminalReconnectingTabs: { a: true } });
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
    expect(deriveTabStatusLabel(maps, "a")).toBe("Reconnecting");
    expect(deriveTabMark(maps, "a").label).toBe("Reconnecting");
  });

  it("keeps Connecting for a first connect", () => {
    expect(deriveTabStatusLabel(makeMaps({ terminalConnecting: { a: true } }), "a")).toBe(
      undefined
    );
  });

  it("keeps a lost session's own word over a lingering reconnect flag", () => {
    const maps = makeMaps({
      terminalReconnectingTabs: { a: true },
      terminalSessionLost: { a: true },
    });
    expect(deriveTabStatusLabel(maps, "a")).toBeUndefined();
  });
});
