import { describe, expect, it } from "vitest";
import { fitHistoryLine, historyTagMin, historyTargetMin } from "./historyLineFit";

/**
 * The second line of a history run is one line (#8076): when its parts do not
 * all fit, the terminal goes whole, the trigger is cut in its name and then
 * goes, then the time; the outcome word stays, cut only when it alone is too
 * long.
 */
describe("fitHistoryLine (#8076)", () => {
  const parts = [
    { key: "tag", full: 100, min: 40 },
    { key: "target", full: 80 },
    { key: "time", full: 50 },
    { key: "outcome", full: 60 },
  ] as const;
  const usual = ["target", "tag", "time", "outcome"] as const;
  const fit = (room: number, order: readonly string[] = usual) =>
    fitHistoryLine(room, parts, order as typeof usual);

  it("shows every part that fits", () => {
    expect(fit(290)).toEqual({ tag: "full", target: "full", time: "full", outcome: "full" });
  });

  it("leaves the terminal out first, whole, so the trigger keeps its name", () => {
    expect(fit(289)).toEqual({ tag: "full", target: "hidden", time: "full", outcome: "full" });
    expect(fit(210)).toMatchObject({ tag: "full", target: "hidden" });
  });

  it("cuts the trigger while its start and '…' still fit", () => {
    expect(fit(209)).toMatchObject({ tag: "cut", target: "hidden" });
    expect(fit(150)).toMatchObject({ tag: "cut", time: "full" });
  });

  it("then leaves out the trigger, then the time; the outcome always stays", () => {
    expect(fit(149)).toEqual({ tag: "hidden", target: "hidden", time: "full", outcome: "full" });
    expect(fit(109)).toEqual({ tag: "hidden", target: "hidden", time: "hidden", outcome: "full" });
    expect(fit(59)).toEqual({ tag: "hidden", target: "hidden", time: "hidden", outcome: "cut" });
  });

  it("keeps a twin run's terminal before its trigger (#7246)", () => {
    const twin = ["tag", "target", "time", "outcome"];
    const withCut = [...parts.slice(0, 1), { key: "target", full: 80, min: 50 }, ...parts.slice(2)];
    expect(fitHistoryLine(250, withCut, twin)).toMatchObject({ tag: "cut", target: "full" });
    expect(fitHistoryLine(190, withCut, twin)).toMatchObject({ tag: "hidden", target: "full" });
    expect(fitHistoryLine(160, withCut, twin)).toMatchObject({ tag: "hidden", target: "cut" });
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
});
