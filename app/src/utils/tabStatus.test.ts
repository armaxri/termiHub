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
  tabWaitingLabel,
  terminalConnectPhase,
  type TabStatusMaps,
  type TerminalConnectPhase,
} from "./tabStatus";
import { connectionStateWord } from "./connectionStateCopy";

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
    // Its own word is "Session lost" (#8641), never "Reconnecting".
    expect(deriveTabStatusLabel(maps, "a")).toBe("Session lost");
  });
});

describe("the tab mark says what the pane says (#8641)", () => {
  it("a tab another window took over reads taken over by that window, not Connected", () => {
    const maps = makeMaps({ terminalWindowEvicted: { a: "Window 2" } });
    expect(deriveTabStatus(maps, "a")).toBe("evicted");
    expect(deriveTabStatusLabel(maps, "a")).toBe("Taken over by Window 2");
    expect(deriveTabMark(maps, "a")).toMatchObject({ status: "evicted" });
  });

  it("a desktop take-over keeps its own word", () => {
    const maps = makeMaps({
      terminalEvicted: { a: true },
      terminalWindowEvicted: { a: "Window 2" },
    });
    expect(deriveTabStatus(maps, "a")).toBe("evicted");
    expect(deriveTabStatusLabel(maps, "a")).toBeUndefined();
    expect(STATUS_LABELS.evicted).toBe("Taken over by another termiHub");
  });

  it("an agent-spawn retry reads Reconnecting during its backoff, not Connection failed", () => {
    // The loop keeps the last attempt's spawn error set while it waits.
    const maps = makeMaps({
      terminalSpawnErrors: { a: "Agent not connected" },
      terminalAutoRetryCount: { a: 2 },
    });
    expect(terminalConnectPhase(maps, "a")).toBe("retrying");
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
    expect(deriveTabStatusLabel(maps, "a")).toBe(connectionStateWord("reconnecting"));
  });

  it("waiting for the agent reads Waiting for agent, whatever the failed create left behind", () => {
    // #9390: the pane says "Waiting for the agent to connect", not "Connecting".
    const withError = makeMaps({
      terminalSpawnErrors: { a: "Agent not connected" },
      terminalWaitingForAgent: { a: "agent-1" },
    });
    const without = makeMaps({ terminalWaitingForAgent: { a: "agent-1" } });
    for (const maps of [withError, without]) {
      expect(terminalConnectPhase(maps, "a")).toBe("waitingForAgent");
      expect(deriveTabStatus(maps, "a")).toBe("waiting");
      expect(deriveTabStatusLabel(maps, "a")).toBe("Waiting for agent");
      expect(tabWaitingLabel(maps, "a")).toBe("Waiting for agent");
      expect(deriveTabMark(maps, "a")).toEqual({
        status: "waiting",
        endKind: undefined,
        label: "Waiting for agent",
      });
    }
    expect(STATUS_LABELS.waiting).toBe("Waiting");
  });

  it("a reconnect waiting for its unplugged serial device reads Waiting for the device (#9390)", () => {
    const maps = makeMaps({
      terminalReconnectingTabs: { a: true, b: true },
      terminalWaitingForDevice: { a: "/dev/tty.usbserial-A10K3P2Q" },
    });
    // The strip's heading: "Waiting for tty.usbserial-A10K3P2Q", never "Reconnecting".
    expect(deriveTabStatus(maps, "a")).toBe("waiting");
    expect(deriveTabStatusLabel(maps, "a")).toBe("Waiting for tty.usbserial-A10K3P2Q");
    expect(deriveTabMark(maps, "a")).toMatchObject({
      status: "waiting",
      label: "Waiting for tty.usbserial-A10K3P2Q",
    });
    // A reconnect that is not waiting for a device still reads Reconnecting.
    expect(deriveTabStatus(maps, "b")).toBe("connecting");
    expect(deriveTabStatusLabel(maps, "b")).toBe(connectionStateWord("reconnecting"));
    expect(tabWaitingLabel(maps, "b")).toBeUndefined();
  });

  it("a stale device port without a reconnect waits for nothing", () => {
    const maps = makeMaps({ terminalWaitingForDevice: { a: "/dev/ttyUSB0" } });
    expect(tabWaitingLabel(maps, "a")).toBeUndefined();
    expect(deriveTabStatus(maps, "a")).toBe("connected");
  });

  it("a session lost or taken over wins over a device wait", () => {
    const maps = makeMaps({
      terminalReconnectingTabs: { a: true, b: true },
      terminalWaitingForDevice: { a: "/dev/ttyUSB0", b: "/dev/ttyUSB1" },
      terminalSessionLost: { a: true },
      terminalEvicted: { b: true },
    });
    expect(deriveTabStatus(maps, "a")).toBe("disconnected");
    expect(deriveTabStatus(maps, "b")).toBe("evicted");
  });

  it("a reattaching tab reads Restoring session, not Connected", () => {
    const maps = makeMaps({ terminalReattaching: { a: true } });
    expect(terminalConnectPhase(maps, "a")).toBe("restoring");
    expect(deriveTabStatus(maps, "a")).toBe("connecting");
    expect(deriveTabStatusLabel(maps, "a")).toBe("Restoring session");
  });

  it("a lost session reads Session lost, not Session ended", () => {
    const maps = makeMaps({ terminalSessionLost: { a: true }, terminalExitedTabs: { b: true } });
    expect(deriveTabStatus(maps, "a")).toBe("disconnected");
    expect(deriveTabStatusLabel(maps, "a")).toBe("Session lost");
    // A session that ended otherwise keeps "Session ended".
    expect(deriveTabStatusLabel(maps, "b")).toBeUndefined();
  });

  it("ranks the connect phases as the overlay does", () => {
    const all = makeMaps({
      terminalReattaching: { a: true },
      terminalWaitingForAgent: { a: "agent-1" },
      terminalAutoRetryCount: { a: 1 },
      terminalConnecting: { a: true },
      terminalSpawnErrors: { a: "boom" },
    });
    expect(terminalConnectPhase(all, "a")).toBe("restoring");
    expect(terminalConnectPhase(makeMaps({ terminalSpawnErrors: { a: "boom" } }), "a")).toBe(
      "failed"
    );
    expect(terminalConnectPhase(makeMaps(), "a")).toBeNull();
  });

  // For every connect pane phase, with a stale spawn error or not, the mark is
  // never Connected and is Connection failed only while the pane shows failed.
  const phases: Array<[TerminalConnectPhase, Partial<TabStatusMaps>]> = [
    ["restoring", { terminalReattaching: { a: true } }],
    ["waitingForAgent", { terminalWaitingForAgent: { a: "agent-1" } }],
    ["retrying", { terminalAutoRetryCount: { a: 3 } }],
    ["connecting", { terminalConnecting: { a: true } }],
    ["failed", {}],
  ];
  it.each(phases)("the %s pane never shows a contradicting mark", (phase, overrides) => {
    const spawnErrorCases: Array<Record<string, string>> = [{}, { a: "last attempt failed" }];
    for (const spawnErrors of spawnErrorCases) {
      const maps = makeMaps({ ...overrides, terminalSpawnErrors: spawnErrors });
      const shown = terminalConnectPhase(maps, "a");
      if (phase === "failed" && Object.keys(spawnErrors).length === 0) {
        expect(shown).toBeNull();
        continue;
      }
      expect(shown).toBe(phase);
      const status = deriveTabStatus(maps, "a");
      expect(status).not.toBe("connected");
      expect(status === "failed").toBe(phase === "failed");
    }
  });
});
