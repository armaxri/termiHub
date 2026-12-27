/** What a monitor row says on an agent (#6052) and where it checks from (#6039). */
import { describe, expect, it } from "vitest";
import type { HttpMonitorState } from "@/types/network";
import { monitorServiceState } from "@/utils/serviceState";
import {
  monitorFailure,
  monitorFailureSteps,
  monitorMarkWord,
  monitorNextSteps,
  monitorOnlyLabel,
  monitorProblems,
  monitorReasonLine,
  monitorRowMarker,
  monitorRowTooltip,
  monitorRunActions,
  monitorRunState,
} from "./monitorRow";

const NOW = 1_700_000_100_000;

function monitor(over: Partial<HttpMonitorState> = {}): HttpMonitorState {
  return {
    config: {
      id: "m",
      url: "https://m.example/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 5_000,
    },
    running: true,
    paused: false,
    lastResult: { monitorId: "m", statusCode: 200, latencyMs: 3, ok: true, timestampMs: NOW },
    ...over,
  };
}

describe("a monitor on an agent reads like a service (#6052)", () => {
  it.each([
    ["notReachable", "Offline"],
    ["stopping", "Stopping"],
    ["starting", "Starting"],
    ["error", "Not started"],
  ] as const)("%s: says so on its row, not running", (status, word) => {
    const row = monitorRowMarker(monitor({ status, running: false }), NOW);
    expect(row.label).toBe(word);
  });

  it("the marker is the state word; the reason has its own line", () => {
    const why = "Its agent is not connected. It may still run there; termiHub cannot tell.";
    expect(monitorRowMarker(monitor({ status: "notReachable", reason: why }), NOW).label).toBe(
      "Offline"
    );
  });

  it("a running or stopped one keeps its own markers", () => {
    expect(monitorRowMarker(monitor({ status: "running" }), NOW).label).toBe("Up");
    expect(monitorRowMarker(monitor({ status: "stopped", running: false }), NOW)?.kind).toBe(
      "stopped"
    );
  });

  it("a stopped one whose last check failed says so, not Stopped (#6215)", () => {
    const failed = { monitorId: "m", ok: false, error: "connection refused", timestampMs: NOW };
    const row = monitorRowMarker(
      monitor({ status: "stopped", running: false, lastResult: failed }),
      NOW
    );
    expect(row).toEqual({ kind: "lastCheckFailed", label: "Stopped, last check failed" });
    // Stopped stays for one that was stopped after a good check, or before any.
    expect(monitorRowMarker(monitor({ running: false }), NOW).kind).toBe("stopped");
    expect(monitorRowMarker(monitor({ running: false, lastResult: null }), NOW).kind).toBe(
      "stopped"
    );
  });

  it("its tooltip gives the reason and that it is stopped (#6215)", () => {
    const failed = { monitorId: "m", ok: false, error: "connection refused", timestampMs: NOW };
    const lines = monitorRowTooltip(monitor({ running: false, lastResult: failed }), NOW);
    // Its state once, first: stopped after the failed check (#8199).
    expect(lines[0]).toBe("Stopped, last check failed: connection refused");
    expect(lines.join("\n").match(/connection refused/g)).toHaveLength(1);
  });

  it("an older backend without a status reads from its running flag", () => {
    expect(monitorServiceState({ running: true })).toBe("running");
    expect(monitorServiceState({ running: false })).toBe("stopped");
    expect(monitorServiceState({ running: false, status: "notReachable" })).toBe("notReachable");
  });
});

describe("where it checks from (#6039)", () => {
  it("names the agent in the tooltip, and nothing for this computer", () => {
    expect(monitorRowTooltip(monitor(), NOW, "Edge box").join("\n")).toContain(
      "Checks from Edge box"
    );
    expect(monitorRowTooltip(monitor(), NOW).join(" ")).not.toContain("Checks from");
    const why = "Its agent is not connected.";
    expect(monitorRowTooltip(monitor({ reason: why }), NOW, "Edge box").join("\n")).toContain(why);
  });
});

describe("what a row offers in each state", () => {
  const offers = (
    over: Partial<HttpMonitorState>,
    host: Parameters<typeof monitorRunActions>[1] = { kind: "thisComputer" }
  ) => monitorRunActions(monitor(over), host);

  it("a running one pauses and stops; a paused one resumes and stops", () => {
    expect(offers({ status: "running" })).toEqual({ pause: true, resume: false, stop: true });
    expect(offers({ status: "running", paused: true })).toEqual({
      pause: false,
      resume: true,
      stop: true,
    });
  });

  it("a stopped or failed one starts again", () => {
    expect(offers({ status: "stopped", running: false })).toEqual({
      pause: false,
      resume: true,
      stop: false,
    });
    expect(offers({ status: "error", running: false }).resume).toBe(true);
  });

  it("stopping offers nothing to run, not reachable only Stop", () => {
    expect(offers({ status: "stopping" })).toEqual({ pause: false, resume: false, stop: false });
    expect(offers({ status: "notReachable" }, { kind: "agent", agentId: "a" })).toEqual({
      pause: false,
      resume: false,
      stop: true,
    });
  });

  it("one whose machine cannot be read does not start again where it cannot", () => {
    expect(offers({ status: "error", running: false }, { kind: "unreadable" }).resume).toBe(false);
  });
});

describe("the next step a reason comes with", () => {
  it("cannot read where it runs: set it up again", () => {
    expect(
      monitorNextSteps(monitor({ status: "error", running: false }), { kind: "unreadable" }, false)
    ).toEqual([{ id: "setUpAgain", label: "Set it up again" }]);
  });

  it("its agent is offline: connect it", () => {
    const m = monitor({ status: "notReachable" });
    const host = { kind: "agent", agentId: "a" } as const;
    expect(monitorNextSteps(m, host, false)).toEqual([
      { id: "connectAgent", label: "Connect agent" },
    ]);
    expect(monitorNextSteps(m, host, true)).toEqual([]);
  });

  it("a healthy one here has none", () => {
    expect(monitorNextSteps(monitor(), { kind: "thisComputer" }, false)).toEqual([]);
  });
});

describe("why the last check failed (#7955)", () => {
  const at = { monitorId: "m", ok: false, timestampMs: NOW };

  it("says the check's error, or the status that came back and the one expected", () => {
    expect(monitorFailure(monitor({ lastResult: { ...at, error: "timed out" } }))).toBe(
      "timed out"
    );
    expect(monitorFailure(monitor({ lastResult: { ...at, statusCode: 503 } }))).toBe(
      "HTTP 503, expected 200"
    );
  });

  it("says nothing for a good check, none yet, or a reason of its own", () => {
    expect(monitorFailure(monitor())).toBeUndefined();
    expect(monitorFailure(monitor({ lastResult: undefined }))).toBeUndefined();
    const offline = monitor({ lastResult: { ...at, error: "timed out" }, reason: "Offline" });
    expect(monitorFailure(offline)).toBeUndefined();
  });

  it("offers Edit… always and Start only while it is stopped", () => {
    const failed = { lastResult: { ...at, error: "timed out" } };
    const runs = { pause: false, resume: true, stop: false };
    expect(monitorFailureSteps(monitor({ ...failed, running: false }), runs)).toEqual({
      edit: true,
      start: true,
    });
    expect(monitorFailureSteps(monitor({ ...failed, running: true }), runs)).toEqual({
      edit: true,
      start: false,
    });
    expect(monitorFailureSteps(monitor(), runs)).toEqual({ edit: false, start: false });
  });
  it("a failing one reads Down", () => {
    const down = monitor({
      lastResult: { monitorId: "m", ok: false, statusCode: 503, timestampMs: NOW },
    });
    expect(monitorRowMarker(down, NOW).label).toBe("Down");
  });
});

describe("a failed monitor says why under its row (#8333)", () => {
  const HERE = { kind: "thisComputer" } as const;
  const failed = { monitorId: "m", ok: false, error: "Connection refused", timestampMs: NOW };

  it("a down one: its reason and Edit…, no Start while it still checks", () => {
    const line = monitorReasonLine(monitor({ lastResult: failed }), NOW, HERE, true);
    expect(line).toEqual({
      text: "Connection refused",
      steps: [{ id: "edit", label: "Edit…" }],
      tone: "error",
    });
  });

  it("a stopped one after a failed check: its reason, Edit… and Start", () => {
    const m = monitor({ running: false, status: "stopped", lastResult: failed });
    const line = monitorReasonLine(m, NOW, HERE, true);
    expect(line?.text).toBe("Connection refused");
    expect(line?.steps.map((s) => s.id)).toEqual(["edit", "start"]);
  });

  it("an unexpected status says what came back and what was expected", () => {
    const bad = { monitorId: "m", ok: false, statusCode: 503, timestampMs: NOW };
    expect(monitorReasonLine(monitor({ lastResult: bad }), NOW, HERE, true)?.text).toBe(
      "HTTP 503, expected 200"
    );
  });

  it("one not started where termiHub cannot read: its reason and Set it up again", () => {
    const m = monitor({
      running: false,
      status: "error",
      reason: "Not started: termiHub cannot read where it runs.",
      lastResult: undefined,
    });
    const line = monitorReasonLine(m, NOW, { kind: "unreadable" }, false);
    expect(line?.text).toBe("Not started: termiHub cannot read where it runs.");
    expect(line?.steps.map((s) => s.id)).toEqual(["setUpAgain"]);
  });

  it("says nothing for an up, stopped, paused or offline one", () => {
    const ok = monitorReasonLine(monitor(), NOW, HERE, true);
    const stopped = monitorReasonLine(monitor({ running: false }), NOW, HERE, true);
    const paused = monitorReasonLine(monitor({ paused: true }), NOW, HERE, true);
    const offline = monitorReasonLine(
      monitor({ running: false, status: "notReachable", reason: "Its agent is not connected." }),
      NOW,
      HERE,
      false
    );
    expect([ok, stopped, paused, offline]).toEqual([null, null, null, null]);
  });

  it("a down one and a stopped-after-failure one never show the same mark word", () => {
    const down = monitorRowMarker(monitor({ lastResult: failed }), NOW).kind;
    const stopped = monitorRowMarker(monitor({ running: false, lastResult: failed }), NOW).kind;
    expect(down).toBe("down");
    expect(stopped).toBe("lastCheckFailed");
    expect(monitorMarkWord(down)).toBeUndefined();
    expect(monitorMarkWord(stopped)).toBe("monitor.marker.stopped");
  });
});

describe("a monitor's mark follows the service row's rule (#9039)", () => {
  it.each([
    ["up", "running"],
    ["stopped", "stopped"],
    ["checking", "checking"],
    ["starting", "starting"],
    ["stopping", "stopping"],
    ["down", "failed"],
    ["notStarted", "failed"],
    ["overdue", "failing"],
    ["agentOffline", "offline"],
    ["paused", null],
    ["lastCheckFailed", null],
  ] as const)("%s is marked as a %s service", (kind, state) => {
    expect(monitorRunState(kind)).toBe(state);
  });

  it("a stop owed to an agent that is gone is Pending, as a service's (#8414)", () => {
    expect(monitorRunState("stopping", true)).toBe("stopPending");
    expect(monitorRunState("up", true)).toBe("running");
  });

  it("an overdue one says since when it has not checked, in the warning tone", () => {
    const old = monitor({
      lastResult: {
        monitorId: "m",
        statusCode: 200,
        latencyMs: 3,
        ok: true,
        timestampMs: NOW - 10 * 60_000,
      },
    });
    const line = monitorReasonLine(old, NOW, { kind: "thisComputer" }, true);
    expect(line?.tone).toBe("warning");
    expect(line?.text).toMatch(/^No check since \d{2}:\d{2}\.$/);
    expect(line?.steps).toEqual([]);
  });
});

describe("the Monitors' counts (#9344)", () => {
  const failed = { monitorId: "m", statusCode: 503, latencyMs: 3, ok: false, timestampMs: NOW };

  it("count only what needs a look, the most urgent first, in its rows' words", () => {
    const list = [
      monitor(),
      monitor({ paused: true }),
      monitor({ running: false }),
      monitor({ lastResult: failed }),
      monitor({ lastResult: failed }),
      monitor({ status: "error", running: false, lastResult: null }),
      monitor({ running: false, lastResult: failed }),
      monitor({ lastResult: { ...failed, ok: true, timestampMs: NOW - 10 * 60_000 } }),
      monitor({ status: "notReachable", running: false }),
    ];
    expect(monitorProblems(list, NOW)).toEqual([
      { id: "down", label: "2 down", tone: "error" },
      { id: "notStarted", label: "1 not started", tone: "error" },
      { id: "lastCheckFailed", label: "1 failed", tone: "error" },
      { id: "overdue", label: "1 overdue", tone: "failing" },
      { id: "agentOffline", label: "1 offline" },
    ]);
  });

  it("nothing to count when every monitor is fine", () => {
    expect(monitorProblems([monitor(), monitor({ paused: true })], NOW)).toEqual([]);
  });

  it("says what pressing a count shows", () => {
    expect(monitorOnlyLabel("overdue")).toBe("Only overdue monitors.");
  });
});
