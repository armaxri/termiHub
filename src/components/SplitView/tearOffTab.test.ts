/**
 * Tear-off placement (#7059): where a tab released outside its window goes.
 */
import { describe, it, expect, vi } from "vitest";
import { planTearOff, tearOffTab, type TearOffOps } from "./tearOffTab";

const POINT = { x: -60, y: 140 };

function ops(over: Partial<TearOffOps> & { tabsBefore?: number; tabsAfter?: number } = {}) {
  const { tabsBefore = 3, tabsAfter = tabsBefore - 1, ...rest } = over;
  let moved = false;
  const o: TearOffOps = {
    windowAtDropPoint: vi.fn().mockResolvedValue(null),
    moveTabToWindow: vi.fn(() => {
      moved = true;
      return Promise.resolve();
    }),
    moveWindowToDropPoint: vi.fn().mockResolvedValue(undefined),
    isSecondaryWindow: vi.fn(() => false),
    windowTabCount: vi.fn(() => (moved ? tabsAfter : tabsBefore)),
    closeWindow: vi.fn().mockResolvedValue(undefined),
    ...rest,
  };
  return o;
}

describe("planTearOff", () => {
  it.each([
    [
      "onto another window",
      "win-2",
      false,
      { kind: "handOff", label: "win-2", closeSource: false },
    ],
    [
      "the only tab of a secondary window onto another window",
      "main",
      true,
      { kind: "handOff", label: "main", closeSource: true },
    ],
    ["onto empty desktop", null, false, { kind: "newWindow" }],
    ["the only tab of a secondary window onto empty desktop", null, true, { kind: "moveWindow" }],
  ] as const)("%s", (_label, target, onlyTab, expected) => {
    expect(planTearOff(target, onlyTab)).toEqual(expected);
  });
});

describe("tearOffTab", () => {
  it("opens a new window under the release point over empty desktop", async () => {
    const o = ops();
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.windowAtDropPoint).toHaveBeenCalledWith(POINT);
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", { kind: "new", at: POINT });
    expect(o.closeWindow).not.toHaveBeenCalled();
  });

  it("moves the tab into the termiHub window under the release point", async () => {
    const o = ops({ windowAtDropPoint: vi.fn().mockResolvedValue("win-2") });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", {
      kind: "existing",
      label: "win-2",
    });
    expect(o.closeWindow).not.toHaveBeenCalled();
  });

  it("closes a secondary window once its only tab joined another window", async () => {
    const o = ops({
      windowAtDropPoint: vi.fn().mockResolvedValue("main"),
      isSecondaryWindow: () => true,
      tabsBefore: 1,
    });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", { kind: "existing", label: "main" });
    expect(o.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("keeps the window open when the hand-off failed and the tab stayed", async () => {
    const o = ops({
      windowAtDropPoint: vi.fn().mockResolvedValue("main"),
      isSecondaryWindow: () => true,
      tabsBefore: 1,
      tabsAfter: 1,
    });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.closeWindow).not.toHaveBeenCalled();
  });

  it("moves a secondary window holding only this tab instead of opening another", async () => {
    const o = ops({ isSecondaryWindow: () => true, tabsBefore: 1 });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveWindowToDropPoint).toHaveBeenCalledWith(POINT);
    expect(o.moveTabToWindow).not.toHaveBeenCalled();
    expect(o.closeWindow).not.toHaveBeenCalled();
  });

  it("the main window's only tab still opens a new window", async () => {
    const o = ops({ tabsBefore: 1 });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveWindowToDropPoint).not.toHaveBeenCalled();
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", { kind: "new", at: POINT });
  });

  it("a secondary window with more tabs opens a new window", async () => {
    const o = ops({ isSecondaryWindow: () => true, tabsBefore: 2 });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", { kind: "new", at: POINT });
  });

  it("falls back to a new window when the window lookup fails", async () => {
    const o = ops({ windowAtDropPoint: vi.fn().mockRejectedValue(new Error("no backend")) });
    await tearOffTab("t1", "p1", POINT, o);
    expect(o.moveTabToWindow).toHaveBeenCalledWith("t1", "p1", { kind: "new", at: POINT });
  });

  it("swallows a failed window move (the tab stays where it is)", async () => {
    const o = ops({
      isSecondaryWindow: () => true,
      tabsBefore: 1,
      moveWindowToDropPoint: vi.fn().mockRejectedValue(new Error("denied")),
    });
    await expect(tearOffTab("t1", "p1", POINT, o)).resolves.toBeUndefined();
  });
});
