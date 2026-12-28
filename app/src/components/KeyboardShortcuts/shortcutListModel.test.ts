/**
 * The one shortcut list (#9774): groups in the one order with the one
 * sentence-case name, one row per action with its second keys, the scope
 * hint, the "Changed" flag and the shared search.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearOverrides,
  getDefaultBindings,
  setOverride,
  unbindAction,
} from "@/services/keybindings";
import type { KeyBinding } from "@/types/keybindings";
import { SHORTCUT_CATEGORY_LABELS, SHORTCUT_CATEGORY_ORDER } from "./shortcutCategories";
import { bindingScopeHint, shortcutListModel, type ShortcutListRow } from "./shortcutListModel";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const all = getDefaultBindings();
const byAction = (action: string): KeyBinding => all.find((b) => b.action === action)!;

/** Every row of the model, by action. */
function rows(options?: Parameters<typeof shortcutListModel>[1]): Map<string, ShortcutListRow> {
  const groups = shortcutListModel(all, options);
  return new Map(groups.flatMap((g) => g.rows).map((r) => [r.action, r]));
}

afterEach(() => {
  clearOverrides();
  vi.restoreAllMocks();
});

describe("shortcutListModel (#9774)", () => {
  it("lists the groups in the one order with the one sentence-case name", () => {
    const groups = shortcutListModel(all, { experimental: true });
    expect(groups.map((g) => g.category)).toEqual(
      SHORTCUT_CATEGORY_ORDER.filter((c) => groups.some((g) => g.category === c))
    );
    for (const g of groups) expect(g.label).toBe(SHORTCUT_CATEGORY_LABELS[g.category]);
    expect(groups.map((g) => g.label)).toContain("Navigation / split");
    for (const label of Object.values(SHORTCUT_CATEGORY_LABELS)) {
      // Sentence case: no capital after the first word, "/" aside.
      expect(label.split(/\s+/).slice(1).join(" ")).toBe(
        label.split(/\s+/).slice(1).join(" ").toLowerCase()
      );
    }
  });

  it("hides the Remote desktop group while experimental features are off", () => {
    expect(shortcutListModel(all).some((g) => g.category === "remote-desktop")).toBe(false);
    expect(
      shortcutListModel(all, { experimental: true }).some((g) => g.category === "remote-desktop")
    ).toBe(true);
  });

  it("lists a two-key action once, under its one name, with both keys", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
    const list = rows();
    expect(list.has("show-shortcuts-outside-terminal")).toBe(false);
    expect(list.has("focus-next-region-anywhere")).toBe(false);
    const help = list.get("show-shortcuts")!;
    expect(help.name).toBe("Show keyboard shortcuts");
    expect(help.members.map((b) => b.action)).toEqual([
      "show-shortcuts",
      "show-shortcuts-outside-terminal",
    ]);
    // The key that yields to a terminal first, the other "in terminals".
    expect(help.keys.map((k) => [k.text, k.note])).toEqual([
      ["F1", null],
      ["Ctrl+F1", "in terminals"],
    ]);
    expect(list.get("focus-next-region")!.name).toBe("Focus next region");
  });

  it("names a row by its short displayLabel when it has one", () => {
    const withShort = all.find((b) => b.displayLabel && b.sameActionAs === undefined);
    expect(withShort).toBeDefined();
    expect(rows({ experimental: true }).get(withShort!.action)!.name).toBe(withShort!.displayLabel);
  });

  it("says where a limited action works, and nothing for one that works everywhere", () => {
    const list = rows();
    expect(list.get("find-in-terminal")!.scopeHint).toBe("Terminal tabs");
    expect(list.get("toggle-sidebar")!.scopeHint).toBeNull();
    // A pair works everywhere when one of its keys does.
    expect(list.get("show-shortcuts")!.scopeHint).toBeNull();
    expect(bindingScopeHint(byAction("show-shortcuts-outside-terminal"))).toBe(
      "Not in a focused terminal"
    );
  });

  it("flags a row Changed when one of its keys is the user's", () => {
    expect(rows().get("toggle-sidebar")!.changed).toBe(false);
    setOverride("toggle-sidebar", { key: "y", ctrl: true, shift: true });
    expect(rows().get("toggle-sidebar")!.changed).toBe(true);
    setOverride("show-shortcuts-outside-terminal", { key: "F2" });
    expect(rows().get("show-shortcuts")!.changed).toBe(true);
  });

  it("shows a row when its action or a second key matches the search", () => {
    expect([...rows({ query: "sidebar" }).keys()]).toContain("toggle-sidebar");
    expect([...rows({ query: "zzzz-nothing" }).keys()]).toEqual([]);
    // "changed" finds the rows the user changed, as in Settings (#8913).
    setOverride("toggle-sidebar", { key: "y", ctrl: true, shift: true });
    expect([...rows({ query: "changed" }).keys()]).toContain("toggle-sidebar");
  });

  it("applies the extra filter to the bindings, e.g. Changed only", () => {
    setOverride("toggle-sidebar", { key: "y", ctrl: true, shift: true });
    const changedOnly = rows({ include: (b) => b.action === "toggle-sidebar" });
    expect([...changedOnly.keys()]).toEqual(["toggle-sidebar"]);
  });

  it("lists no key for an unbound action, which reads Not set", () => {
    unbindAction("toggle-sidebar");
    expect(rows().get("toggle-sidebar")!.keys).toEqual([]);
  });
});
