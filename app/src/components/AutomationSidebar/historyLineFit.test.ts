import { describe, expect, it } from "vitest";
import { fitHistoryLine, historyTagMin, historyTargetMin } from "./historyLineFit";

/**
 * The second line of a history run is one line (#8076): when its parts do not
 * all fit, the trigger is cut in its name and then goes, then the terminal,
 * cut in its middle and then gone (#8118), then the time; the outcome word
 * stays, cut only when it alone is too long. A twin run's terminal (#7246)
 * is what stays.
 */
describe("fitHistoryLine (#8076, #8118)", () => {
  const parts = [
    { key: "tag", full: 100, min: 40 },
    { key: "target", full: 80, min: 50 },
    { key: "time", full: 50 },
    { key: "outcome", full: 60 },
  ] as const;
  const usual = ["tag", "target", "time", "outcome"] as const;
  const fit = (room: number, order: readonly string[] = usual) =>
    fitHistoryLine(room, parts, order as typeof usual);

  it("shows every part that fits", () => {
    expect(fit(290)).toEqual({ tag: "full", target: "full", time: "full", outcome: "full" });
  });

  it("cuts the trigger first, then leaves it out, so the terminal stays whole", () => {
    expect(fit(289)).toEqual({ tag: "cut", target: "full", time: "full", outcome: "full" });
    expect(fit(229)).toEqual({ tag: "hidden", target: "full", time: "full", outcome: "full" });
  });

  it("then cuts the terminal in its middle, then leaves it out", () => {
    expect(fit(189)).toEqual({ tag: "hidden", target: "cut", time: "full", outcome: "full" });
    expect(fit(159)).toEqual({ tag: "hidden", target: "hidden", time: "full", outcome: "full" });
  });

  it("then leaves out the time; the outcome always stays", () => {
    expect(fit(109)).toEqual({ tag: "hidden", target: "hidden", time: "hidden", outcome: "full" });
    expect(fit(59)).toEqual({ tag: "hidden", target: "hidden", time: "hidden", outcome: "cut" });
  });

  it("keeps a twin run's terminal last of all (#7246, #8118)", () => {
    const twin = ["tag", "time", "outcome", "target"];
    expect(fit(189, twin)).toEqual({
      tag: "hidden",
      target: "full",
      time: "hidden",
      outcome: "full",
    });
    expect(fit(139, twin)).toEqual({
      tag: "hidden",
      target: "full",
      time: "hidden",
      outcome: "hidden",
    });
    expect(fit(60, twin)).toEqual({
      tag: "hidden",
      target: "cut",
      time: "hidden",
      outcome: "hidden",
    });
  });

  it("shows everything when nothing was measured (no layout)", () => {
    expect(fit(0)).toEqual({ tag: "full", target: "full", time: "full", outcome: "full" });
  });
});

describe("historyTagMin (#8076)", () => {
  it("keeps the fixed words, a readable start of the name (four letters) and '…'", () => {
    expect(historyTagMin({ before: "by ", name: "History caller", after: "" })).toBe("by Hist…");
    expect(historyTagMin({ before: "by schedule “", name: "Nightly", after: "”" })).toBe(
      "by schedule “Nigh…”"
    );
  });

  it("keeps the end a caller's name is cut to in its middle", () => {
    expect(
      historyTagMin(
        { before: "by ", name: "Nightly backup of the Frankfurt replica", after: "" },
        8
      )
    ).toBe("by Nigh…replica");
  });

  it("never cuts a name too short to gain from the cut", () => {
    expect(historyTagMin({ before: "by ", name: "hotkey", after: "" })).toBe("by hotkey");
  });

  it("is the whole trigger when it has no name to cut", () => {
    expect(historyTagMin({ before: "by you", name: "", after: "" })).toBe("by you");
  });
});

describe("historyTargetMin (#7246, #8076)", () => {
  it("keeps 'on', a readable start, '…' and the end that tells terminals apart", () => {
    expect(historyTargetMin({ before: "on ", name: "pr-auto-local", after: "" }, 8)).toBe(
      "on pr-a…local"
    );
    expect(historyTargetMin({ before: "on ", name: "web", after: "" }, 8)).toBe("on web");
  });

  it("never cuts a terminal's name at its end: too short to cut in its middle, it is whole", () => {
    expect(historyTargetMin({ before: "on ", name: "Build Box", after: "" }, 8)).toBe(
      "on Build Box"
    );
  });

  it("keeps where a twin's name parts from its twins' (#8118)", () => {
    const twins = ["pr-auto-ssh-0c243c7e", "pr-auto-local-0c243c7e"];
    expect(historyTargetMin({ before: "on ", name: twins[1], after: "" }, 8)).toBe(
      "on pr-a…0c243c7e"
    );
    expect(historyTargetMin({ before: "on ", name: twins[1], after: "" }, 8, twins)).toBe(
      "on pr-a…local-0c243c7e"
    );
    expect(historyTargetMin({ before: "on ", name: twins[0], after: "" }, 8, twins)).toBe(
      "on pr-a…ssh-0c243c7e"
    );
  });
});
