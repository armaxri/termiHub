import { describe, it, expect } from "vitest";
import { settingsSearchFindsSomething } from "./useSettingsSearchFinds";

describe("settingsSearchFindsSomething (#9223)", () => {
  it("is false for a search Settings would find nothing for", () => {
    expect(settingsSearchFindsSomething("zzzz")).toBe(false);
  });

  it("is true for a shortcut-only name", () => {
    expect(settingsSearchFindsSomething("command palette")).toBe(true);
  });

  it("is true for a setting, a key and the changed filter", () => {
    expect(settingsSearchFindsSomething("scrollback")).toBe(true);
    expect(settingsSearchFindsSomething("ctrl+k")).toBe(true);
    expect(settingsSearchFindsSomething("changed")).toBe(true);
  });

  it("is false for an empty search", () => {
    expect(settingsSearchFindsSomething("   ")).toBe(false);
  });
});
