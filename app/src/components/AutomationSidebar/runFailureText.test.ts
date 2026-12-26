/**
 * The one formatter of a failed run (#7158): each failure kind's reason in
 * product words, its next step, and whether running it again can help.
 */
import { describe, expect, it } from "vitest";
import { parseRunFailure, type RunFailure } from "@/services/runFailure";
import { describeFailedRun, describeRunFailure } from "./runFailureText";

/** kind → reason, next (a pattern, or null), retryable. */
const CASES: [RunFailure, string, RegExp | null, boolean][] = [
  [
    { kind: "outputTimeout", pattern: "deployed", isRegex: false, timeoutMs: 60_000 },
    "Waited 60 s for “deployed”, but it never appeared.",
    /run it again; otherwise correct the text or give the step more time/,
    true,
  ],
  [
    { kind: "outputTimeout", pattern: "done\\d+", isRegex: true, timeoutMs: 300 },
    "Waited 0.3 s for text matching “done\\d+”, but none appeared.",
    /more time/,
    true,
  ],
  [
    { kind: "outputEnded", pattern: "ok", isRegex: false },
    "Stopped waiting for “ok” before it appeared.",
    /Run it again/,
    true,
  ],
  [
    { kind: "invalidPattern", pattern: "(" },
    "“(” is not a valid regular expression.",
    /Correct the pattern/,
    false,
  ],
  [
    { kind: "disconnected" },
    "The terminal stopped accepting input.",
    /Connect the terminal again/,
    true,
  ],
  [
    { kind: "disconnected", typed: 1, total: 3 },
    "The terminal stopped accepting input after 1 of 3 parts were typed.",
    /Connect the terminal again/,
    true,
  ],
  [
    { kind: "waitTimedOut", minutes: 5 },
    "Nobody pressed Continue within 5 minutes, so nothing more was typed.",
    /press Continue/,
    true,
  ],
  [
    { kind: "waitGone" },
    "The terminal was closed or disconnected while the run waited for you.",
    /Connect the terminal again/,
    true,
  ],
  [{ kind: "unattended" }, "It stops to let you type", /Run it yourself/, true],
  [
    { kind: "programRefused", program: "rm" },
    "“rm” was not allowed to run.",
    /Allow the program/,
    true,
  ],
  [
    { kind: "programRefused", program: "rm", reason: "You did not allow “rm”." },
    "You did not allow “rm”.",
    /Allow the program/,
    true,
  ],
  [
    { kind: "programExit", program: "make", exitCode: 2 },
    "“make” ended with exit code 2.",
    /Run it by hand/,
    true,
  ],
  [
    { kind: "programExit", program: "make", exitCode: null },
    "“make” ended with an error.",
    /Run it by hand/,
    true,
  ],
  [
    { kind: "programTimeout", program: "make" },
    "“make” ran too long and was stopped.",
    /takes so long/,
    true,
  ],
  [
    { kind: "programError", program: "make", detail: "not found" },
    "“make” could not be run: not found",
    /is on this computer/,
    true,
  ],
  [
    { kind: "scriptUnconfirmed", path: "/a.sh" },
    "The script file “/a.sh” was not confirmed on this computer.",
    /Run script step/,
    false,
  ],
  [
    { kind: "scriptUnreadable", path: "/a.sh", detail: "gone" },
    "The script file “/a.sh” could not be read.",
    /still there/,
    false,
  ],
  [
    { kind: "missingAutomation" },
    "The automation this step runs was deleted.",
    /Choose another one/,
    false,
  ],
  [
    { kind: "automationCycle", chain: "“A” → “B” → “A”" },
    "Automations call each other in a circle: “A” → “B” → “A”.",
    /Take out one/,
    false,
  ],
  [
    { kind: "tooDeep", limit: 8 },
    "Automations call each other more than 8 levels deep.",
    /fewer automations/,
    false,
  ],
  [
    { kind: "loopLimit", limit: 1000 },
    "A loop ran 1000 times and its condition still held.",
    /condition/,
    false,
  ],
  [
    { kind: "nestingLimit", limit: 10 },
    "Conditions and loops are nested more than 10 levels deep.",
    /fewer steps/,
    false,
  ],
  [
    { kind: "unknownStep", stepKind: "teleport" },
    "A step (teleport) is from a newer termiHub.",
    /Update termiHub/,
    false,
  ],
  [
    { kind: "unsupported", step: "wait-for-output" },
    "A Wait for output step cannot run here: this run has no terminal.",
    /in a terminal/,
    false,
  ],
  [{ kind: "blocked", reason: "Step 2 runs a deleted automation." }, "Step 2 runs", null, false],
  [{ kind: "other", detail: "boom" }, "Boom", null, false],
];

describe("describeRunFailure (#7158)", () => {
  it.each(CASES)("words %o", (failure, reason, next, retryable) => {
    const text = describeRunFailure(failure);
    expect(text.reason.startsWith(reason)).toBe(true);
    if (next === null) expect(text.next).toBeNull();
    else expect(text.next).toMatch(next);
    expect(text.retryable).toBe(retryable);
    // Never the runner's kebab-case step ids or milliseconds.
    expect(text.reason).not.toMatch(/wait-for-output|\d ms\b/);
  });

  it("names the called automation and keeps the inner kind's words and action", () => {
    const text = describeRunFailure({
      kind: "nested",
      automation: "Build",
      step: 2,
      inner: { kind: "outputTimeout", pattern: "ok", isRegex: false, timeoutMs: 1000 },
    });
    expect(text.reason).toBe("In “Build”, step 2: Waited 1 s for “ok”, but it never appeared.");
    expect(text.retryable).toBe(true);
  });

  it("says how often a retried step was tried", () => {
    expect(describeRunFailure({ kind: "disconnected", attempts: 3 }).reason).toBe(
      "The terminal stopped accepting input. It was tried 3 times."
    );
  });

  it("every kind survives a round trip through the stored record", () => {
    for (const [failure] of CASES) {
      expect(parseRunFailure(JSON.parse(JSON.stringify(failure)))).toEqual(failure);
    }
  });

  it("rejects a stored failure it does not understand", () => {
    expect(parseRunFailure(undefined)).toBeUndefined();
    expect(parseRunFailure({ kind: "fromTheFuture" })).toBeUndefined();
    expect(parseRunFailure({ kind: "outputTimeout", pattern: 1 })).toBeUndefined();
    expect(
      parseRunFailure({ kind: "nested", automation: "a", step: 1, inner: {} })
    ).toBeUndefined();
  });
});

describe("describeFailedRun", () => {
  it("prefers the kind, falls back to the text of an old record, else nothing", () => {
    expect(describeFailedRun({ failure: { kind: "disconnected" }, error: "raw" })?.reason).toBe(
      "The terminal stopped accepting input."
    );
    expect(describeFailedRun({ error: "target closed" })).toEqual({
      reason: "Target closed",
      next: null,
      retryable: false,
    });
    expect(describeFailedRun({})).toBeNull();
  });
});

describe("a dropped link while the terminal reconnects (#9030)", () => {
  it("says a reconnect is in progress instead of asking to connect again", () => {
    for (const failure of [{ kind: "disconnected" }, { kind: "waitGone" }]) {
      expect(describeFailedRun({ failure }, { reconnecting: true })?.next).toBe(
        "A reconnect is in progress. Run it again once the terminal is back."
      );
      // The History, read later, keeps the plain words.
      expect(describeFailedRun({ failure })?.next).toBe(
        "Connect the terminal again, then run it again."
      );
    }
  });

  it("leaves other failures' next step alone", () => {
    const failure = { kind: "programExit", program: "make", exitCode: 2 };
    expect(describeFailedRun({ failure }, { reconnecting: true })?.next).toBe(
      describeFailedRun({ failure })?.next
    );
  });
});
