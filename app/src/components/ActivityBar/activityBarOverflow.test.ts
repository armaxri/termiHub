import { describe, expect, it } from "vitest";
import {
  ACTIVITY_BAR_COLLAPSE_ORDER,
  LOGS_ITEM_KEY,
  computeActivityBarOverflow,
  moreViewsLabel,
} from "./activityBarOverflow";

/** The bar's items in order, as the bar renders them above the gear. */
const KEYS = [
  "connections",
  "files",
  "recent-sessions",
  "workspaces",
  "automations",
  "services",
  "network-tools",
  "plugins",
  LOGS_ITEM_KEY,
];
const ITEM = 48;

function split(available: number | null, pinned: string[] = ["connections"]) {
  return computeActivityBarOverflow({ keys: KEYS, available, itemSize: ITEM, pinned });
}

describe("computeActivityBarOverflow (#8762)", () => {
  it("shows every item before layout (jsdom)", () => {
    expect(split(null)).toEqual({ shown: KEYS, hidden: [] });
  });

  it("shows every item when they and the gear fit", () => {
    expect(split(10 * ITEM)).toEqual({ shown: KEYS, hidden: [] });
    // Sub-pixel rounding does not move an item out.
    expect(split(10 * ITEM - 0.4).hidden).toEqual([]);
  });

  it("keeps room for the gear and More views once one item does not fit", () => {
    // 9 slots: 7 items, More views and the gear.
    const { shown, hidden } = split(9 * ITEM);
    expect(shown).toHaveLength(7);
    expect(hidden).toEqual(["plugins", LOGS_ITEM_KEY]);
  });

  it("hides the Log viewer first, then the views by rank", () => {
    // 330 px: the 800x600 window with the Transfers panel open, 6 slots.
    const { shown, hidden } = split(330);
    expect(shown).toEqual(["connections", "files", "services", "workspaces"].sort(byBar));
    expect(hidden).toEqual(
      ["recent-sessions", "automations", "network-tools", "plugins", LOGS_ITEM_KEY].sort(byBar)
    );
  });

  it("never hides a pinned item, even in a bar too short for it", () => {
    const { shown } = split(ITEM, ["connections", "plugins"]);
    expect(shown).toEqual(["connections", "plugins"]);
  });

  it("keeps the active view while ranked views go", () => {
    const { shown, hidden } = split(330, ["connections", "plugins"]);
    expect(shown).toContain("plugins");
    expect(hidden).not.toContain("plugins");
    expect(shown).toHaveLength(4);
  });

  it("hides an unranked view before the ranked ones", () => {
    const keys = ["connections", "files", "future-view", LOGS_ITEM_KEY];
    const { hidden } = computeActivityBarOverflow({
      keys,
      available: 4 * ITEM,
      itemSize: ITEM,
      pinned: ["connections"],
    });
    expect(hidden).toEqual(["future-view", LOGS_ITEM_KEY]);
  });

  it("ranks every optional view and the Log viewer", () => {
    for (const key of KEYS.filter((k) => k !== "connections")) {
      expect(ACTIVITY_BAR_COLLAPSE_ORDER).toContain(key);
    }
    expect(ACTIVITY_BAR_COLLAPSE_ORDER[0]).toBe(LOGS_ITEM_KEY);
  });
});

describe("moreViewsLabel", () => {
  it("counts and names the hidden items", () => {
    expect(moreViewsLabel(["Plugins"])).toBe("1 more view: Plugins");
    expect(moreViewsLabel(["Plugins", "Log viewer"])).toBe("2 more views: Plugins, Log viewer");
  });
});

function byBar(a: string, b: string): number {
  return KEYS.indexOf(a) - KEYS.indexOf(b);
}
