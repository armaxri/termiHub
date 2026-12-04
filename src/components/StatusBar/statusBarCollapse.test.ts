import { describe, expect, it } from "vitest";
import {
  collapseSteps,
  computeStatusBarCollapse,
  requiredWidth,
  type CollapseInput,
  type CollapseSlot,
} from "./statusBarCollapse";

function slot(
  id: string,
  priority: number,
  full: number,
  compact: number | null = null,
  compactPriority?: number
): CollapseSlot {
  return { id, priority, compactPriority, side: "left", full, compact };
}

/** The bar's items with the ranks StatusBar.tsx gives them. */
const SLOTS: CollapseSlot[] = [
  slot("schedules", 48, 120, 20, 28),
  slot("ssh", 100, 240, 120, 90),
  slot("host", 96, 200, 110, 88),
  slot("cpu", 44, 60),
  slot("mem", 42, 70),
  slot("disk", 40, 70),
  slot("swap", 20, 70),
  slot("net", 21, 170),
  slot("services", 50, 80, 20, 24),
  slot("persistent", 33, 30),
];

function input(available: number, slots = SLOTS): CollapseInput {
  return { slots, available, gap: 10, overflowWidth: 30 };
}

const LEVEL = { hidden: 0, compact: 1, full: 2 } as const;

function levelsAt(available: number, slots = SLOTS): Record<string, number> {
  const result = computeStatusBarCollapse(input(available, slots));
  return Object.fromEntries(
    slots.map((s) => [
      s.id,
      result.hidden.includes(s.id)
        ? LEVEL.hidden
        : result.compact.includes(s.id)
          ? LEVEL.compact
          : LEVEL.full,
    ])
  );
}

describe("computeStatusBarCollapse (#6390)", () => {
  it("leaves everything as it is when it fits", () => {
    const total = SLOTS.reduce((sum, s) => sum + s.full, 0) + 10 * (SLOTS.length - 1);
    expect(requiredWidth(input(0), new Set(), new Set())).toBe(total);
    expect(computeStatusBarCollapse(input(total))).toEqual({ compact: [], hidden: [] });
  });

  it("takes its steps in one fixed order: Swap and Net, short counts, then the rest", () => {
    expect(collapseSteps(SLOTS).map((s) => `${s.kind}:${s.ids.join("+")}`)).toEqual([
      "hide:swap",
      "hide:net",
      "compact:services",
      "compact:schedules",
      "hide:persistent",
      "hide:disk",
      "hide:mem",
      "hide:cpu",
      "hide:schedules",
      "hide:services",
      "compact:host",
      "compact:ssh",
      "hide:host",
      "hide:ssh",
    ]);
  });

  it("keeps the session and host readable while any metric shows", () => {
    for (let width = 0; width <= 1400; width += 5) {
      const level = levelsAt(width);
      const metricShown = ["cpu", "mem", "disk", "swap", "net"].some((id) => level[id] > 0);
      if (metricShown) {
        expect(level.ssh, `ssh at ${width}`).toBe(LEVEL.full);
        expect(level.host, `host at ${width}`).toBe(LEVEL.full);
      }
    }
  });

  it("never shows an item less in a wider bar", () => {
    let previous = levelsAt(0);
    for (let width = 5; width <= 1600; width += 5) {
      const now = levelsAt(width);
      for (const id of Object.keys(now)) {
        expect(now[id], `${id} at ${width}px`).toBeGreaterThanOrEqual(previous[id]);
      }
      previous = now;
    }
    expect(Object.values(previous).every((level) => level === LEVEL.full)).toBe(true);
  });

  it("takes only as many steps as it needs", () => {
    // Hiding Swap (70, but "+N" takes 30) is enough.
    const total = requiredWidth(input(0), new Set(), new Set());
    expect(computeStatusBarCollapse(input(total - 30))).toEqual({
      compact: [],
      hidden: ["swap"],
    });
  });

  it("an item's short form comes before its hiding, and hiding drops the short form", () => {
    const slots = [slot("a", 10, 100, 40)];
    expect(computeStatusBarCollapse(input(60, slots))).toEqual({ compact: ["a"], hidden: [] });
    expect(computeStatusBarCollapse(input(35, slots))).toEqual({ compact: [], hidden: ["a"] });
  });

  it("shortens items of one rank together, so like items look alike", () => {
    const tied = [slot("a", 50, 100, 10, 20), slot("b", 50, 100, 10, 20), slot("c", 60, 50)];
    // Shortening one would do, but both go: 10 + 10 + 50 + 2 gaps.
    expect(computeStatusBarCollapse(input(250, tied))).toEqual({
      compact: ["a", "b"],
      hidden: [],
    });
    expect(collapseSteps(tied).map((s) => `${s.kind}:${s.ids.join("+")}`)).toEqual([
      "compact:a+b",
      "hide:a+b",
      "hide:c",
    ]);
  });

  it("spaces each side on its own and reserves room for +N", () => {
    const sides: CollapseSlot[] = [
      slot("left", 10, 100),
      { ...slot("right", 20, 100), side: "right" },
    ];
    expect(requiredWidth(input(0, sides), new Set(), new Set())).toBe(200);
    expect(requiredWidth(input(0, sides), new Set(), new Set(["left"]))).toBe(130);
  });

  it("hides everything when even the top item does not fit", () => {
    const result = computeStatusBarCollapse(input(20, [slot("ssh", 100, 200, 30)]));
    expect(result).toEqual({ compact: [], hidden: ["ssh"] });
  });
});
