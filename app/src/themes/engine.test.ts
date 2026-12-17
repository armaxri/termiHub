import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  applyTheme,
  previewTheme,
  getXtermTheme,
  getCurrentTheme,
  onThemeChange,
  getThemeRevision,
  dispose,
} from "./engine";
import { darkTheme } from "./dark";
import { lightTheme } from "./light";
import { createCustomTheme } from "./customThemes";
import type { ThemeDefinition } from "./types";

/** Stub matchMedia so we can control the `prefers-color-scheme` value. */
function stubMatchMedia(prefersDark: boolean) {
  const listeners: Array<(e: { matches: boolean }) => void> = [];
  const mql = {
    matches: prefersDark,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn((_: string, cb: (e: { matches: boolean }) => void) => {
      listeners.push(cb);
    }),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  window.matchMedia = vi.fn().mockReturnValue(mql);
  return { mql, listeners };
}

let originalMatchMedia: typeof window.matchMedia;

beforeEach(() => {
  originalMatchMedia = window.matchMedia;
  dispose();
  document.documentElement.style.cssText = "";
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe("applyTheme", () => {
  it("defaults to dark theme when setting is undefined", () => {
    applyTheme(undefined);
    expect(getCurrentTheme().id).toBe("dark");
  });

  it("applies dark theme for 'dark' setting", () => {
    applyTheme("dark");
    expect(getCurrentTheme().id).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--bg-primary")).toBe(
      darkTheme.colors.bgPrimary
    );
  });

  it("applies light theme for 'light' setting", () => {
    applyTheme("light");
    expect(getCurrentTheme().id).toBe("light");
    expect(document.documentElement.style.getPropertyValue("--bg-primary")).toBe(
      lightTheme.colors.bgPrimary
    );
  });

  it("applies per-scheme elevation shadows tuned for the theme", () => {
    // Dark: heavy dark-alpha shadow. Light: softer, lower-alpha shadow so depth
    // reads on pale surfaces. The two must differ, and light must be lighter.
    applyTheme("dark");
    const darkShadow = document.documentElement.style.getPropertyValue("--shadow-md");
    applyTheme("light");
    const lightShadow = document.documentElement.style.getPropertyValue("--shadow-md");
    expect(darkShadow).not.toBe("");
    expect(lightShadow).not.toBe("");
    expect(lightShadow).not.toBe(darkShadow);
    expect(darkShadow).toContain("rgba(0, 0, 0, 0.3)");
    expect(lightShadow).toContain("rgba(0, 0, 0, 0.12)");
  });

  it("restores the dark shadow set when switching light -> dark", () => {
    applyTheme("light");
    applyTheme("dark");
    expect(document.documentElement.style.getPropertyValue("--shadow-overlay")).toContain(
      "rgba(0, 0, 0, 0.75)"
    );
  });

  it("tints the tab drop preview harder on light themes (#7936)", () => {
    const tint = (token: string) =>
      parseFloat(document.documentElement.style.getPropertyValue(token));
    const tokens = [
      "--drop-preview-fill",
      "--drop-preview-edge",
      "--drop-preview-center-fill",
      "--drop-preview-center-edge",
    ];
    applyTheme("dark");
    const dark = tokens.map(tint);
    applyTheme("light");
    const light = tokens.map(tint);
    tokens.forEach((token, i) => {
      expect(dark[i], token).toBeGreaterThan(0);
      expect(light[i], token).toBeGreaterThan(dark[i]);
    });
  });

  it("resolves system mode to dark when OS prefers dark", () => {
    stubMatchMedia(true);
    applyTheme("system");
    expect(getCurrentTheme().id).toBe("dark");
  });

  it("resolves system mode to light when OS prefers light", () => {
    stubMatchMedia(false);
    applyTheme("system");
    expect(getCurrentTheme().id).toBe("light");
  });

  it("registers a matchMedia listener in system mode", () => {
    const { mql } = stubMatchMedia(true);
    applyTheme("system");
    expect(mql.addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("does not register a matchMedia listener in explicit mode", () => {
    const { mql } = stubMatchMedia(true);
    applyTheme("dark");
    expect(mql.addEventListener).not.toHaveBeenCalled();
  });

  it("applies a matching custom theme by custom:<id>", () => {
    const custom: ThemeDefinition = {
      ...createCustomTheme("dark", "Neon"),
      id: "neon",
      colors: { ...darkTheme.colors, accentColor: "#ff00ff" },
    };
    applyTheme("custom:neon", [custom]);
    expect(getCurrentTheme().id).toBe("neon");
    expect(document.documentElement.style.getPropertyValue("--accent-color")).toBe("#ff00ff");
  });

  it("falls back to dark when the custom theme id is missing", () => {
    applyTheme("custom:gone", []);
    expect(getCurrentTheme().id).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--bg-primary")).toBe(
      darkTheme.colors.bgPrimary
    );
  });
});

describe("previewTheme", () => {
  it("applies a full theme definition live and fires callbacks", () => {
    const cb = vi.fn();
    onThemeChange(cb);
    const draft: ThemeDefinition = {
      ...createCustomTheme("light", "Draft"),
      id: "draft",
      colors: { ...lightTheme.colors, bgPrimary: "#0a0a0a" },
    };
    previewTheme(draft);
    expect(getCurrentTheme().id).toBe("draft");
    expect(document.documentElement.style.getPropertyValue("--bg-primary")).toBe("#0a0a0a");
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

describe("getXtermTheme", () => {
  it("returns dark terminal colors by default", () => {
    applyTheme("dark");
    const xt = getXtermTheme();
    expect(xt.background).toBe(darkTheme.colors.terminalBg);
    expect(xt.foreground).toBe(darkTheme.colors.terminalFg);
    expect(xt.red).toBe(darkTheme.colors.ansiRed);
  });

  it("returns light terminal colors after switching to light", () => {
    applyTheme("light");
    const xt = getXtermTheme();
    expect(xt.background).toBe(lightTheme.colors.terminalBg);
    expect(xt.foreground).toBe(lightTheme.colors.terminalFg);
    expect(xt.red).toBe(lightTheme.colors.ansiRed);
  });

  it("contains all 16 ANSI color keys", () => {
    applyTheme("dark");
    const xt = getXtermTheme();
    const ansiKeys = [
      "black",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "white",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ];
    for (const key of ansiKeys) {
      expect(xt).toHaveProperty(key);
    }
  });

  it("passes scrollbar slider colors so xterm's built-in scrollbar matches the theme", () => {
    applyTheme("dark");
    const xt = getXtermTheme();
    expect(xt.scrollbarSliderBackground).toBe(darkTheme.colors.scrollbarThumb);
    expect(xt.scrollbarSliderHoverBackground).toBe(darkTheme.colors.scrollbarThumbHover);
    expect(xt.scrollbarSliderActiveBackground).toBeTruthy();
  });

  it("updates scrollbar slider colors when switching themes", () => {
    applyTheme("light");
    const xt = getXtermTheme();
    expect(xt.scrollbarSliderBackground).toBe(lightTheme.colors.scrollbarThumb);
    expect(xt.scrollbarSliderHoverBackground).toBe(lightTheme.colors.scrollbarThumbHover);
  });
});

describe("onThemeChange", () => {
  it("fires callbacks when OS theme changes in system mode", () => {
    const { listeners } = stubMatchMedia(true);
    applyTheme("system");

    const cb = vi.fn();
    onThemeChange(cb);

    // Simulate OS theme change
    listeners[0]({ matches: false });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(getCurrentTheme().id).toBe("light");
  });

  it("fires callbacks when a theme is applied from settings", () => {
    applyTheme("dark");
    const cb = vi.fn();
    onThemeChange(cb);
    applyTheme("solarized-light");
    expect(cb).toHaveBeenCalledTimes(1);
    expect(getCurrentTheme().id).toBe("solarized-light");
  });

  it("bumps the theme revision on every apply and preview", () => {
    const before = getThemeRevision();
    applyTheme("light");
    expect(getThemeRevision()).toBe(before + 1);
    previewTheme(createCustomTheme("dark", "Draft"));
    expect(getThemeRevision()).toBe(before + 2);
  });

  it("unsubscribe stops further callbacks", () => {
    const { listeners } = stubMatchMedia(true);
    applyTheme("system");

    const cb = vi.fn();
    const unsub = onThemeChange(cb);
    unsub();

    listeners[0]({ matches: false });
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("dispose", () => {
  it("removes media listener and clears callbacks", () => {
    const { mql } = stubMatchMedia(true);
    applyTheme("system");

    const cb = vi.fn();
    onThemeChange(cb);

    dispose();
    expect(mql.removeEventListener).toHaveBeenCalled();
  });
});
