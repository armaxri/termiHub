import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOOT_THEME_STORAGE_KEY,
  bootThemeHint,
  earlyThemeSetting,
  readBootTheme,
  rememberBootTheme,
  type BootThemeHint,
} from "./bootTheme";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { solarizedLightTheme } from "./solarized-light";
import { createCustomTheme } from "./customThemes";
import { applyTheme } from "./engine";

const CHROME_RS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../src-tauri/src/window/chrome.rs"),
  "utf8"
);

/** Stub the OS color scheme seen by `matchMedia`. */
function setOsDark(dark: boolean): void {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
}

/**
 * The boot script exactly as the backend builds it (`boot_theme_script` in
 * chrome.rs): its `format!` template with the placeholders filled in.
 */
function bootScript(fallback: BootThemeHint): string {
  const start = CHROME_RS.indexOf('r#"(function () {{');
  const end = CHROME_RS.indexOf('})();"#', start);
  if (start < 0 || end < 0) throw new Error("boot_theme_script template not found");
  const template = CHROME_RS.slice(start + 3, end + 5);
  return template
    .replace("{fallback}", JSON.stringify(fallback))
    .replace("{BOOT_THEME_STORAGE_KEY}", BOOT_THEME_STORAGE_KEY)
    .replace("{DARK_BG}", darkTheme.colors.bgPrimary)
    .replace("{LIGHT_BG}", lightTheme.colors.bgPrimary)
    .replace(/\{\{/g, "{")
    .replace(/\}\}/g, "}");
}

/** Run the boot script against this jsdom page, as the webview does at document start. */
function runBootScript(fallback: BootThemeHint): void {
  new Function(bootScript(fallback))();
}

/** jsdom's `localStorage` is not usable under this Node; use an in-memory one. */
function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

const root = document.documentElement;
let originalMatchMedia: typeof window.matchMedia;

beforeEach(() => {
  originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
  });
  delete window.__TERMIHUB_BOOT_THEME__;
  root.removeAttribute("style");
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  window.localStorage.clear();
  delete window.__TERMIHUB_BOOT_THEME__;
  root.removeAttribute("style");
});

describe("bootThemeHint (#7229)", () => {
  it("keeps System as System, resolved at the next start", () => {
    expect(bootThemeHint("system", lightTheme)).toEqual({ setting: "system" });
  });

  it("treats an unset theme as Dark", () => {
    expect(bootThemeHint(undefined, darkTheme)).toEqual({
      setting: "dark",
      background: darkTheme.colors.bgPrimary,
      scheme: "dark",
    });
  });

  it("names an explicit built-in theme", () => {
    expect(bootThemeHint("solarized-light", solarizedLightTheme)).toEqual({
      setting: "solarized-light",
      background: solarizedLightTheme.colors.bgPrimary,
      scheme: "light",
    });
  });

  it("keeps only the colours of a custom theme", () => {
    const custom = createCustomTheme("light", "Mine");
    expect(bootThemeHint(`custom:${custom.id}`, custom)).toEqual({
      background: custom.colors.bgPrimary,
      scheme: "light",
    });
  });
});

describe("earlyThemeSetting (#7229)", () => {
  it("applies System and built-in themes early", () => {
    expect(earlyThemeSetting({ setting: "system" })).toBe("system");
    expect(earlyThemeSetting({ setting: "light" })).toBe("light");
  });

  it("waits for the settings otherwise", () => {
    expect(earlyThemeSetting(null)).toBeUndefined();
    expect(earlyThemeSetting({ background: "#eeeeee", scheme: "light" })).toBeUndefined();
    expect(earlyThemeSetting({ setting: "custom:x" })).toBeUndefined();
  });
});

describe("remembering the applied theme (#7229)", () => {
  it("applyTheme stores what the next start paints", () => {
    applyTheme("light");
    expect(JSON.parse(window.localStorage.getItem(BOOT_THEME_STORAGE_KEY)!)).toEqual({
      setting: "light",
      background: lightTheme.colors.bgPrimary,
      scheme: "light",
    });
  });

  it("readBootTheme prefers the boot script's theme over storage", () => {
    rememberBootTheme("light", lightTheme);
    expect(readBootTheme()?.setting).toBe("light");
    window.__TERMIHUB_BOOT_THEME__ = { setting: "system" };
    expect(readBootTheme()).toEqual({ setting: "system" });
  });

  it("readBootTheme survives junk in storage", () => {
    window.localStorage.setItem(BOOT_THEME_STORAGE_KEY, "{not json");
    expect(readBootTheme()).toBeNull();
  });
});

describe("the boot script paints the startup theme (#7229)", () => {
  const darkFallback: BootThemeHint = {
    setting: "dark",
    background: darkTheme.colors.bgPrimary,
    scheme: "dark",
  };

  it("a fresh profile on a light system starts light", () => {
    setOsDark(false);
    runBootScript({ setting: "system" });
    expect(root.style.getPropertyValue("--boot-bg")).toBe(lightTheme.colors.bgPrimary);
    expect(root.style.getPropertyValue("--bg-primary")).toBe(lightTheme.colors.bgPrimary);
    expect(root.style.colorScheme).toBe("light");
    expect(earlyThemeSetting(readBootTheme())).toBe("system");
  });

  it("a fresh profile on a dark system starts dark", () => {
    setOsDark(true);
    runBootScript({ setting: "system" });
    expect(root.style.getPropertyValue("--boot-bg")).toBe(darkTheme.colors.bgPrimary);
    expect(root.style.colorScheme).toBe("dark");
  });

  it("an existing profile with no theme stays dark on a light system", () => {
    setOsDark(false);
    runBootScript(darkFallback);
    expect(root.style.getPropertyValue("--boot-bg")).toBe(darkTheme.colors.bgPrimary);
    expect(earlyThemeSetting(readBootTheme())).toBe("dark");
  });

  it("the last applied theme wins over the saved one", () => {
    setOsDark(true);
    applyTheme("solarized-light");
    root.removeAttribute("style");
    runBootScript(darkFallback);
    expect(root.style.getPropertyValue("--boot-bg")).toBe(solarizedLightTheme.colors.bgPrimary);
    expect(readBootTheme()?.setting).toBe("solarized-light");
  });

  it("ignores a malformed background", () => {
    runBootScript({ background: "red", scheme: "dark" });
    expect(root.style.getPropertyValue("--boot-bg")).toBe("");
  });
});
