/** The settings the command palette finds (#6675). */
import { describe, expect, it } from "vitest";
import { SETTINGS_REGISTRY } from "@/components/Settings/settingsRegistry";
import { paletteSettings, rankPaletteSettings } from "./paletteSettings";

describe("paletteSettings", () => {
  it("lists every setting with its page's name", () => {
    const settings = paletteSettings(true);
    expect(settings).toHaveLength(SETTINGS_REGISTRY.length);
    const fontSize = settings.find((s) => s.key === "setting:fontSize");
    expect(fontSize).toMatchObject({
      label: "Font size",
      category: "appearance",
      page: "Appearance",
    });
  });

  it("leaves out experimental settings while experimental features are off", () => {
    const experimental = SETTINGS_REGISTRY.filter((s) => s.experimental).map(
      (s) => `setting:${s.id}`
    );
    expect(experimental.length).toBeGreaterThan(0);
    const keys = paletteSettings(false).map((s) => s.key);
    expect(keys.some((key) => experimental.includes(key))).toBe(false);
  });
});

describe("rankPaletteSettings", () => {
  const settings = paletteSettings(false);

  it("puts a label match first", () => {
    expect(rankPaletteSettings(settings, "font size")[0]?.key).toBe("setting:fontSize");
  });

  it("finds a setting by its page's name", () => {
    const keys = rankPaletteSettings(settings, "appearance").map((s) => s.key);
    expect(keys).toContain("setting:fontSize");
  });

  it("does not match scattered letters", () => {
    expect(rankPaletteSettings(settings, "fntsz")).toEqual([]);
  });

  // #7139: several words match in any order, across the label and aliases.
  it.each([
    ["dark theme", "setting:theme"],
    ["theme dark", "setting:theme"],
    ["terminal colors", "setting:theme"],
    ["reset settings", "setting:resetAllSettings"],
    ["density", "setting:interfaceZoom"],
  ])("finds %s as %s", (query, key) => {
    expect(rankPaletteSettings(settings, query).map((s) => s.key)).toContain(key);
  });

  it("ranks a whole-phrase match before a match of scattered words", () => {
    const keys = rankPaletteSettings(settings, "font size").map((s) => s.key);
    expect(keys[0]).toBe("setting:fontSize");
  });

  it("finds nothing when one of the words matches nothing", () => {
    expect(rankPaletteSettings(settings, "dark zzzunknown")).toEqual([]);
  });
});
