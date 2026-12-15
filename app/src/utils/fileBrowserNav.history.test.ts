/** Back/Forward history of a file browser or transfer pane (#7101). */
import { describe, it, expect } from "vitest";
import {
  EMPTY_NAV_HISTORY,
  NAV_HISTORY_LIMIT,
  navHistoryLabel,
  navHistoryTarget,
  pushNavHistory,
  stepNavHistory,
  type NavHistory,
} from "./fileBrowserNav";

/** Visit `paths` in order from `start`, the way user navigation records them. */
function visit(start: string, ...paths: string[]): { history: NavHistory; current: string } {
  let history = EMPTY_NAV_HISTORY;
  let current = start;
  for (const p of paths) {
    history = pushNavHistory(history, current, p);
    current = p;
  }
  return { history, current };
}

describe("pushNavHistory", () => {
  it("remembers the folder left behind and clears Forward", () => {
    const { history } = visit("/a", "/b", "/c");
    expect(history.back).toEqual(["/a", "/b"]);
    const stepped = stepNavHistory(history, "/c", "back")!;
    expect(stepped.history.forward).toEqual(["/c"]);
    expect(pushNavHistory(stepped.history, "/b", "/d").forward).toEqual([]);
  });

  it("ignores staying put and an unknown start folder", () => {
    expect(pushNavHistory(EMPTY_NAV_HISTORY, "/a", "/a")).toBe(EMPTY_NAV_HISTORY);
    expect(pushNavHistory(EMPTY_NAV_HISTORY, "", "/a")).toBe(EMPTY_NAV_HISTORY);
  });

  it("counts a move whose target is unknown", () => {
    expect(pushNavHistory(EMPTY_NAV_HISTORY, "/a", null).back).toEqual(["/a"]);
  });

  it("does not repeat the folder it just remembered", () => {
    const once = pushNavHistory(EMPTY_NAV_HISTORY, "/a", null);
    expect(pushNavHistory(once, "/a", "/b").back).toEqual(["/a"]);
  });

  it(`keeps at most ${NAV_HISTORY_LIMIT} folders`, () => {
    const paths = Array.from({ length: NAV_HISTORY_LIMIT + 10 }, (_, i) => `/d${i}`);
    const { history } = visit("/start", ...paths);
    expect(history.back).toHaveLength(NAV_HISTORY_LIMIT);
    expect(history.back[history.back.length - 1]).toBe(`/d${NAV_HISTORY_LIMIT + 8}`);
  });
});

describe("stepNavHistory", () => {
  it("returns to a folder after a path-bar jump, and Forward undoes Back", () => {
    const { history, current } = visit("/srv/app/releases/2026.12.1/config", "/var/log");
    const back = stepNavHistory(history, current, "back")!;
    expect(back.target).toBe("/srv/app/releases/2026.12.1/config");
    const forward = stepNavHistory(back.history, back.target, "forward")!;
    expect(forward.target).toBe("/var/log");
    expect(forward.history).toEqual(history);
  });

  it("walks several steps back and forward", () => {
    let { history, current } = visit("/a", "/b", "/c");
    for (const expected of ["/b", "/a"]) {
      const step = stepNavHistory(history, current, "back")!;
      expect(step.target).toBe(expected);
      ({ history } = step);
      current = step.target;
    }
    expect(stepNavHistory(history, current, "back")).toBeNull();
    expect(stepNavHistory(history, current, "forward")!.target).toBe("/b");
  });

  it("skips the folder already shown (a failed listing, a terminal-follow)", () => {
    // /a → /b recorded, but the listing of /b failed: the browser still shows /a.
    const history = pushNavHistory(EMPTY_NAV_HISTORY, "/a", "/b");
    expect(navHistoryTarget(history, "/a", "back")).toBeNull();
    expect(stepNavHistory(history, "/a", "back")).toBeNull();
  });

  it("returns where the user went after the terminal moved the browser", () => {
    // The user went /a → /b; the shell then cd'd and the browser followed to
    // /tmp without recording it. Back goes to /a, Forward then to /tmp.
    const history = pushNavHistory(EMPTY_NAV_HISTORY, "/a", "/b");
    const back = stepNavHistory(history, "/tmp", "back")!;
    expect(back.target).toBe("/a");
    expect(stepNavHistory(back.history, "/a", "forward")!.target).toBe("/tmp");
  });

  it("has nowhere to go from an empty history", () => {
    expect(stepNavHistory(EMPTY_NAV_HISTORY, "/a", "back")).toBeNull();
    expect(stepNavHistory(EMPTY_NAV_HISTORY, "/a", "forward")).toBeNull();
  });
});

describe("navHistoryLabel", () => {
  it("names the target folder", () => {
    expect(navHistoryLabel("back", "/srv/app/config")).toBe("Back to config");
    expect(navHistoryLabel("forward", "C:/Users")).toBe("Forward to Users");
    expect(navHistoryLabel("back", "/")).toBe("Back to /");
  });

  it("says when there is no folder", () => {
    expect(navHistoryLabel("back", null)).toBe("Back (no previous folder)");
    expect(navHistoryLabel("forward", null)).toBe("Forward (no next folder)");
  });
});
