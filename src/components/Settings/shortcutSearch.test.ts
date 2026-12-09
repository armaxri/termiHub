/** Shortcut actions as Settings search results (#7139). */
import { describe, expect, it } from "vitest";
import { searchShortcutActions } from "./shortcutSearch";

function actions(query: string, experimental = false): string[] {
  return searchShortcutActions(query, { experimental }).map((r) => r.action);
}

describe("searchShortcutActions", () => {
  it.each([
    ["toggle sidebar", "toggle-sidebar"],
    ["sidebar toggle", "toggle-sidebar"],
    ["command palette", "command-palette"],
    ["new tab", "new-terminal"],
    ["split", "split-right"],
    ["split down", "split-down"],
  ])("%s finds %s", (query, action) => {
    expect(actions(query)).toContain(action);
  });

  it("finds nothing for an empty query", () => {
    expect(actions("")).toEqual([]);
    expect(actions("   ")).toEqual([]);
  });

  it("needs every word", () => {
    expect(actions("toggle zzzunknown")).toEqual([]);
  });

  it("gives each result its label and current keys", () => {
    const [sidebar] = searchShortcutActions("toggle sidebar");
    expect(sidebar).toMatchObject({ action: "toggle-sidebar", label: "Toggle sidebar" });
    expect(sidebar?.keys).toMatch(/B/);
  });

  it("leaves remote-desktop actions out while experimental features are off", () => {
    expect(actions("release remote desktop keyboard")).toEqual([]);
    expect(actions("release remote desktop keyboard", true).length).toBeGreaterThan(0);
  });
});
