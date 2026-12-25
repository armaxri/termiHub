/** Settings search matches every word in any order, and knows common words (#7139). */
import { describe, expect, it } from "vitest";
import { containsEveryWord, filterSettings, searchWords } from "./settingsRegistry";

/** The ids a query finds. */
function ids(query: string): string[] {
  return filterSettings(query).map((s) => s.id);
}

describe("searchWords", () => {
  it("lower-cases and splits on any whitespace", () => {
    expect(searchWords("  Dark \t Theme ")).toEqual(["dark", "theme"]);
    expect(searchWords("   ")).toEqual([]);
  });
});

describe("containsEveryWord", () => {
  it("needs every word, in any order", () => {
    expect(containsEveryWord("Theme dark light", ["dark", "theme"])).toBe(true);
    expect(containsEveryWord("Theme dark light", ["theme", "dark"])).toBe(true);
    expect(containsEveryWord("Theme dark light", ["dark", "blue"])).toBe(false);
    expect(containsEveryWord("anything", [])).toBe(true);
  });
});

describe("filterSettings with several words (#7139)", () => {
  it.each([
    ["dark theme", "theme"],
    ["theme dark", "theme"],
    ["system theme", "theme"],
    ["dark mode", "theme"],
    ["color scheme", "theme"],
    ["terminal colors", "theme"],
    ["ansi colors", "theme"],
    ["density", "interfaceZoom"],
    ["compact", "interfaceZoom"],
    ["rebind", "keybindings"],
    ["conflict", "keybindings"],
    ["reset shortcuts", "keybindings"],
    ["reset settings", "resetAllSettings"],
    ["settings reset", "resetAllSettings"],
    ["lock now", "credentialAutoLockMinutes"],
  ])("%s finds %s", (query, id) => {
    expect(ids(query)).toContain(id);
  });

  it.each(["high contrast", "contrast theme", "accessibility", "a11y"])(
    "%s finds Appearance ▸ Theme, where the high contrast themes are picked (#7232)",
    (query) => {
      const found = filterSettings(query);
      expect(found.find((s) => s.id === "theme")?.category).toBe("appearance");
    }
  );

  it("still needs every word: one unknown word finds nothing", () => {
    expect(ids("dark zzzunknown")).toEqual([]);
  });

  it("matches a word in the description, another in a keyword", () => {
    // "Colors of the app and the terminal" (description) + "palette" (keyword).
    expect(ids("app palette")).toContain("theme");
  });
});
