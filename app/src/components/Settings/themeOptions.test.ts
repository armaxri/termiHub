import { describe, it, expect } from "vitest";
import { darkTheme } from "@/themes/dark";
import type { ThemeDefinition } from "@/themes";
import { BUILTIN_THEME_OPTIONS, buildThemeOptions, themeLabel } from "./themeOptions";

const custom: ThemeDefinition = { ...darkTheme, id: "mine", name: "My theme" };
const plugin: ThemeDefinition = { ...darkTheme, id: "plugin:ocean/deep", name: "Deep Ocean" };

describe("themeOptions (#6680)", () => {
  it("lists built-in (with high contrast), custom, then plugin themes", () => {
    const options = buildThemeOptions([custom], [plugin]);
    expect(options.map((o) => o.value)).toEqual([
      ...BUILTIN_THEME_OPTIONS.map((o) => o.value),
      "custom:mine",
      "plugin:ocean/deep",
    ]);
    expect(options.map((o) => o.value)).toContain("high-contrast-dark");
    expect(options.map((o) => o.value)).toContain("high-contrast-light");
    expect(options.filter((o) => o.plugin).map((o) => o.label)).toEqual(["Deep Ocean"]);
  });

  it("lists System first and says what it switches between (#8720)", () => {
    expect(BUILTIN_THEME_OPTIONS[0]).toEqual({ value: "system", label: "System (dark or light)" });
    expect(buildThemeOptions()[0].value).toBe("system");
    expect(themeLabel("system")).toBe("System (dark or light)");
  });

  it("labels built-in, custom and plugin settings", () => {
    expect(themeLabel("solarized-dark")).toBe("Solarized Dark");
    expect(themeLabel("custom:mine", [custom])).toBe("My theme");
    expect(themeLabel("plugin:ocean/deep", [], [plugin])).toBe("Deep Ocean");
  });

  it("falls back to Dark for an unset or unknown setting", () => {
    expect(themeLabel(undefined)).toBe("Dark");
    expect(themeLabel("custom:deleted")).toBe("Dark");
    expect(themeLabel("plugin:gone/theme")).toBe("Dark");
  });
});
