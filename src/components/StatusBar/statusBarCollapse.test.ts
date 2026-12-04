import { describe, expect, it } from "vitest";
import {
  computeStatusBarCollapse,
  requiredWidth,
  type CollapseInput,
  type CollapseSlot,
} from "./statusBarCollapse";

function slot(id: string, priority: number, full: number, compact: number | null = null) {
  return { id, priority, side: "left", full, compact } satisfies CollapseSlot;
}

const SLOTS: CollapseSlot[] = [
  slot("ssh", 100, 200, 30),
  slot("monitoring", 90, 300, 250),
  slot("schedules", 50, 120, 20),
  slot("services", 55, 100, 20),
  slot("persistent", 45, 30),
];

function input(available: number, slots = SLOTS): CollapseInput {
  return { slots, available, gap: 10, overflowWidth: 30 };
}

describe("computeStatusBarCollapse (#6390)", () => {
  it("leaves everything as it is when it fits", () => {
    // 200 + 300 + 120 + 100 + 30 + 4 gaps
    expect(requiredWidth(input(0), new Set(), new Set())).toBe(790);
    expect(computeStatusBarCollapse(input(790))).toEqual({ compact: [], hidden: [] });
  });

  it("shows the lowest-priority items as icons first", () => {
    // Schedules (50) saves 100 and is enough.
    expect(computeStatusBarCollapse(input(700))).toEqual({ compact: ["schedules"], hidden: [] });
    // Then services (55), then monitoring (90): an item without an icon-only
    // form (persistent) is skipped.
    expect(computeStatusBarCollapse(input(610))).toEqual({
      compact: ["schedules", "services"],
      hidden: [],
    });
    expect(computeStatusBarCollapse(input(560)).compact).toEqual([
      "monitoring",
      "schedules",
      "services",
    ]);
  });

  it("moves the lowest-priority items into the popover once icons are not enough", () => {
    // All icon-only: 30 + 250 + 20 + 20 + 30 + 4 gaps = 390. Hiding persistent
    // alone frees nothing ("+N" takes its 30), so schedules goes too.
    expect(computeStatusBarCollapse(input(380))).toEqual({
      compact: ["ssh", "monitoring", "services"],
      hidden: ["schedules", "persistent"],
    });
    expect(computeStatusBarCollapse(input(330))).toEqual({
      compact: ["ssh", "monitoring"],
      hidden: ["schedules", "services", "persistent"],
    });
  });

  it("gives labels back to the most important items when hiding freed room", () => {
    const slots = [slot("ssh", 100, 100, 20), slot("wide", 10, 300)];
    // Icon-only ssh is not enough; hiding the wide item frees room for ssh's
    // label again: 100 + 10 + 30 (+N) = 140.
    expect(computeStatusBarCollapse(input(140, slots))).toEqual({
      compact: [],
      hidden: ["wide"],
    });
    expect(computeStatusBarCollapse(input(139, slots))).toEqual({
      compact: ["ssh"],
      hidden: ["wide"],
    });
  });

  it("keeps the earlier item on a priority tie", () => {
    const tied = [slot("a", 50, 100, 10), slot("b", 50, 100, 10)];
    expect(computeStatusBarCollapse(input(120, tied))).toEqual({ compact: ["b"], hidden: [] });
  });

  it("spaces each side on its own and reserves room for +N", () => {
    const sides: CollapseSlot[] = [
      slot("left", 10, 100),
      { ...slot("right", 20, 100), side: "right" },
    ];
    // One item per side: no gap between them.
    expect(requiredWidth(input(0, sides), new Set(), new Set())).toBe(200);
    // Hiding the left item leaves "+N" on the left side.
    expect(requiredWidth(input(0, sides), new Set(), new Set(["left"]))).toBe(130);
  });

  it("hides everything when even the top item does not fit", () => {
    const result = computeStatusBarCollapse(input(20, [slot("ssh", 100, 200, 30)]));
    expect(result).toEqual({ compact: [], hidden: ["ssh"] });
  });
});
