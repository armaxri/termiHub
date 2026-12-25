import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { BASE_THEME_ORDER } from "@/themes/customThemes";
import { darkTheme } from "@/themes/dark";
import { lightTheme } from "@/themes/light";
import { windowColorScheme, windowTitle } from "./windowChrome";

describe("windowColorScheme (#7187)", () => {
  it("uses the theme's own color scheme", () => {
    expect(windowColorScheme(darkTheme, false)).toBe("dark");
    expect(windowColorScheme(lightTheme, false)).toBe("light");
  });

  it("follows the OS for the System theme", () => {
    expect(windowColorScheme(darkTheme, true)).toBeNull();
    expect(windowColorScheme(lightTheme, true)).toBeNull();
  });
});

describe("windowTitle (#7187)", () => {
  it("names the active tab", () => {
    expect(windowTitle("build-box", "Prod")).toBe("build-box — termiHub");
  });

  it("names the workspace when the window has no tab", () => {
    expect(windowTitle(null, "Prod")).toBe("Prod — termiHub");
    expect(windowTitle("  ", "Prod")).toBe("Prod — termiHub");
  });

  it("is plain termiHub with neither", () => {
    expect(windowTitle(null, null)).toBe("termiHub");
    expect(windowTitle(undefined, "")).toBe("termiHub");
  });

  it("puts the window name before the app name when given (#8681)", () => {
    expect(windowTitle("build-box", "Prod", "Window 2")).toBe("build-box — Window 2 — termiHub");
    expect(windowTitle(null, "Prod", "Main window")).toBe("Prod — Main window — termiHub");
    expect(windowTitle(null, null, "Window 3")).toBe("Window 3 — termiHub");
    expect(windowTitle("build-box", null, null)).toBe("build-box — termiHub");
  });
});

/**
 * The backend paints a new window in the saved theme before the frontend loads
 * (`app/src-tauri/src/window/chrome.rs`), from its own copy of each built-in
 * theme's color scheme and background. Keep that copy in step with the themes.
 */
describe("backend startup colours (#7187)", () => {
  const chromeRs = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../src-tauri/src/window/chrome.rs"),
    "utf8"
  );
  const entries = [
    ...chromeRs.matchAll(/id: "([^"]+)",\s*dark: (true|false),\s*background: "(#[0-9a-fA-F]{6})"/g),
  ].map(([, id, dark, background]) => ({ id, dark: dark === "true", background }));

  it("lists every built-in theme", () => {
    expect(entries.map((e) => e.id).sort()).toEqual(BASE_THEME_ORDER.map((t) => t.id).sort());
  });

  it.each(BASE_THEME_ORDER.map((t) => [t.id, t] as const))(
    "%s matches its scheme and background",
    (id, theme) => {
      const entry = entries.find((e) => e.id === id);
      expect(entry?.dark).toBe(theme.colorScheme === "dark");
      expect(entry?.background.toLowerCase()).toBe(theme.colors.bgPrimary.toLowerCase());
    }
  );

  it("starts unknown settings in the theme the frontend falls back to", () => {
    expect(entries[0].id).toBe(darkTheme.id);
  });
});
