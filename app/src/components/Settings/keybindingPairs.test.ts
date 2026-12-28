import { describe, it, expect } from "vitest";
import { getDefaultBindings } from "@/services/keybindings";
import { pairKeyNote } from "./keybindingPairs";

/** Settings ▸ Keyboard shows a two-key action as one name with two keys (#6549). */

const all = getDefaultBindings();
const byAction = (action: string) => all.find((b) => b.action === action)!;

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
