import { describe, it, expect } from "vitest";
import { getDefaultBindings } from "@/services/keybindings";
import { orderKeyPairs, pairKeyNote, settingsRowLabel } from "./keybindingPairs";

/** Settings ▸ Keyboard shows a two-key action as one name with two keys (#6549). */

const all = getDefaultBindings();
const byAction = (action: string) => all.find((b) => b.action === action)!;

describe("settingsRowLabel (#6549)", () => {
  it("gives both keys of a pair the action's one name", () => {
    expect(settingsRowLabel(byAction("show-shortcuts"), all)).toBe("Show keyboard shortcuts");
    expect(settingsRowLabel(byAction("show-shortcuts-outside-terminal"), all)).toBe(
      "Show keyboard shortcuts"
    );
    expect(settingsRowLabel(byAction("focus-next-region-anywhere"), all)).toBe("Focus next region");
    expect(settingsRowLabel(byAction("focus-prev-region-anywhere"), all)).toBe(
      "Focus previous region"
    );
  });

  it("keeps the label of an action with one key", () => {
    expect(settingsRowLabel(byAction("toggle-sidebar"), all)).toBe(
      byAction("toggle-sidebar").label
    );
  });
});

describe("pairKeyNote (#6549)", () => {
  it("says which key of a pair also works in a terminal", () => {
    expect(pairKeyNote(byAction("show-shortcuts"), all)).toBe("Also works in a focused terminal");
    expect(pairKeyNote(byAction("focus-next-region-anywhere"), all)).toBe(
      "Also works in a focused terminal"
    );
  });

  it("adds nothing for the yielding key or an unpaired action", () => {
    expect(pairKeyNote(byAction("show-shortcuts-outside-terminal"), all)).toBeNull();
    expect(pairKeyNote(byAction("focus-next-region"), all)).toBeNull();
    expect(pairKeyNote(byAction("toggle-sidebar"), all)).toBeNull();
  });
});

describe("orderKeyPairs (#6549)", () => {
  it("puts each second key right after its action", () => {
    const nav = orderKeyPairs(all.filter((b) => b.category === "navigation")).map((b) => b.action);
    const next = nav.indexOf("focus-next-region");
    const prev = nav.indexOf("focus-prev-region");
    expect(nav[next + 1]).toBe("focus-next-region-anywhere");
    expect(nav[prev + 1]).toBe("focus-prev-region-anywhere");
  });

  it("keeps a second key whose action is filtered out, and loses nothing", () => {
    const only = [byAction("toggle-sidebar"), byAction("focus-next-region-anywhere")];
    expect(orderKeyPairs(only).map((b) => b.action)).toEqual([
      "toggle-sidebar",
      "focus-next-region-anywhere",
    ]);
    const nav = all.filter((b) => b.category === "navigation");
    expect(orderKeyPairs(nav)).toHaveLength(nav.length);
  });
});
