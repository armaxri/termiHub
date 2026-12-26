/**
 * Shortcut text names keys as each platform does (#7188): the meta key is Cmd
 * on macOS, Win on Windows and Super on Linux; copy that suggests modifiers
 * names Cmd only on macOS; and hints name the effective key, not a
 * hand-written "Cmd/Ctrl+W".
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, sep } from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { keyTextMatchesQuery } from "@/components/KeyboardShortcuts/shortcutSearch";
import { terminalKeyRejectionText } from "@/components/Settings/keybindingRecorder";
import {
  modifierOnlyRecordingInstructions,
  modifierOnlyRejectionText,
} from "@/components/Settings/modifierOnlyRecorder";
import { closeLiveSessionConfirmHelp } from "@/components/Settings/SafetyPromptSettings";
import {
  clearOverrides,
  formatBindingForDisplay,
  formatComboForDisplay,
  getActionAccelerator,
  altKeyDisplayName,
  metaKeyDisplayName,
  modKeyAccelerator,
  serializeBinding,
  setOverrides,
  suggestedModifiersText,
  unbindAction,
} from "./keybindings";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64)";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

afterEach(() => {
  clearOverrides();
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  else delete (window.navigator as { userAgent?: string }).userAgent;
});

const META_COMBO = { key: "k", ctrl: true, shift: true, meta: true };

describe("the meta key's display name (#7188)", () => {
  it("is Cmd on macOS, last as in the menu bar", () => {
    setUserAgent(MAC_UA);
    expect(metaKeyDisplayName()).toBe("Cmd");
    expect(formatComboForDisplay(META_COMBO)).toBe("Ctrl+Shift+Cmd+K");
  });

  it("is Win on Windows, last", () => {
    setUserAgent(WIN_UA);
    expect(metaKeyDisplayName()).toBe("Win");
    expect(formatComboForDisplay(META_COMBO)).toBe("Ctrl+Shift+Win+K");
  });

  it("is Super on Linux, last", () => {
    setUserAgent(LINUX_UA);
    expect(metaKeyDisplayName()).toBe("Super");
    expect(formatComboForDisplay(META_COMBO)).toBe("Ctrl+Shift+Super+K");
  });

  it("is Win when a Mac shows the Windows/Linux defaults", () => {
    setUserAgent(MAC_UA);
    expect(formatComboForDisplay(META_COMBO, false)).toBe("Ctrl+Shift+Win+K");
  });

  it("names a modifier-only chord and a user's binding the same way", () => {
    setUserAgent(WIN_UA);
    expect(formatBindingForDisplay({ key: "", ctrl: true, meta: true })).toBe("Ctrl+Win");
    setUserAgent(LINUX_UA);
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Cmd+B" }]);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Ctrl+Super+B");
  });

  it("keeps Cmd in the stored format on every platform", () => {
    for (const ua of [MAC_UA, WIN_UA, LINUX_UA]) {
      setUserAgent(ua);
      expect(serializeBinding(META_COMBO)).toBe("Ctrl+Shift+Cmd+k");
    }
  });
});

describe("macOS names and orders keys as the Mac menu bar does (#9144)", () => {
  const ALL = { key: "k", ctrl: true, alt: true, shift: true, meta: true };

  it("calls the alt key Option and orders Ctrl, Option, Shift, Cmd on macOS", () => {
    setUserAgent(MAC_UA);
    expect(altKeyDisplayName()).toBe("Option");
    expect(formatComboForDisplay(ALL)).toBe("Ctrl+Option+Shift+Cmd+K");
    expect(formatComboForDisplay({ key: "t", meta: true, alt: true })).toBe("Option+Cmd+T");
    expect(formatComboForDisplay({ key: "Left", meta: true, ctrl: true })).toBe("Ctrl+Cmd+Left");
    expect(formatComboForDisplay({ key: "", ctrl: true, alt: true, shift: true })).toBe(
      "Ctrl+Option+Shift"
    );
  });

  it("follows into menus, tooltips and chords", () => {
    setUserAgent(MAC_UA);
    setOverrides([{ action: "toggle-sidebar", key: "Cmd+Alt+Shift+Ctrl+B" }]);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Ctrl+Option+Shift+Cmd+B");
    expect(
      formatBindingForDisplay([
        { key: "k", meta: true },
        { key: "s", meta: true, alt: true },
      ])
    ).toBe("Cmd+K, then Option+Cmd+S");
  });

  it("keeps Windows and Linux as they were", () => {
    for (const ua of [WIN_UA, LINUX_UA]) {
      setUserAgent(ua);
      expect(altKeyDisplayName()).toBe("Alt");
      expect(formatComboForDisplay({ key: "k", ctrl: true, alt: true, shift: true })).toBe(
        "Ctrl+Shift+Alt+K"
      );
    }
    setUserAgent(WIN_UA);
    expect(formatComboForDisplay(ALL)).toBe("Ctrl+Shift+Alt+Win+K");
    setUserAgent(MAC_UA);
    expect(formatComboForDisplay(ALL, false)).toBe("Ctrl+Shift+Alt+Win+K");
  });

  it("keeps Alt and Cmd in the stored format", () => {
    setUserAgent(MAC_UA);
    expect(serializeBinding(ALL)).toBe("Ctrl+Shift+Alt+Cmd+k");
  });
});

describe("the shortcut search reads win and super as the meta key (#7188)", () => {
  it("finds Win and Super keys by win, super, meta or cmd", () => {
    for (const query of ["win", "super", "meta", "cmd", "ctrl win k", "Ctrl+Super+K"]) {
      expect(keyTextMatchesQuery("Ctrl+Win+K", query)).toBe(true);
      expect(keyTextMatchesQuery("Ctrl+Super+K", query)).toBe(true);
    }
    expect(keyTextMatchesQuery("Ctrl+K", "win")).toBe(false);
  });
});

describe("modifier copy per platform (#7188)", () => {
  it("suggests Cmd only on macOS", () => {
    expect(suggestedModifiersText(true)).toBe("Ctrl, Option or Cmd");
    expect(suggestedModifiersText(false)).toBe("Ctrl or Alt");
  });

  it("names the platform's modifiers in the recorder's refusal", () => {
    setUserAgent(MAC_UA);
    expect(terminalKeyRejectionText("Find", { key: "F5" })).toContain("Add Ctrl, Option or Cmd so");
    setUserAgent(WIN_UA);
    expect(terminalKeyRejectionText("Find", { key: "F5" })).toContain("Add Ctrl or Alt so");
    setUserAgent(LINUX_UA);
    expect(terminalKeyRejectionText("Find", { key: "F5" })).not.toContain("Cmd");
  });

  it("names the platform's modifiers in the modifier-only recorder", () => {
    expect(modifierOnlyRecordingInstructions(true)).toContain(
      "such as Ctrl, Option, Shift or Cmd,"
    );
    expect(modifierOnlyRecordingInstructions(false)).toContain("such as Ctrl, Alt or Shift,");
    expect(modifierOnlyRejectionText("non-modifier-key", true)).toBe(
      "Use modifier keys only (Ctrl, Option, Shift, Cmd)."
    );
    expect(modifierOnlyRejectionText("non-modifier-key", false)).toBe(
      "Use modifier keys only (Ctrl, Alt, Shift)."
    );
    setUserAgent(WIN_UA);
    expect(modifierOnlyRecordingInstructions()).not.toContain("Cmd");
    expect(modifierOnlyRejectionText("non-modifier-key")).not.toContain("Cmd");
  });
});

describe("hints name the effective key (#7188)", () => {
  it("names close tab as Cmd+W on macOS and Ctrl+Shift+W on Windows and Linux", () => {
    setUserAgent(MAC_UA);
    expect(closeLiveSessionConfirmHelp()).toContain("close-group shortcuts (e.g. Cmd+W).");
    setUserAgent(WIN_UA);
    expect(closeLiveSessionConfirmHelp()).toContain("close-group shortcuts (e.g. Ctrl+Shift+W).");
    setUserAgent(LINUX_UA);
    expect(closeLiveSessionConfirmHelp()).toContain("close-group shortcuts (e.g. Ctrl+Shift+W).");
  });

  it("follows a rebound close tab and drops the example when it is unbound", () => {
    setUserAgent(LINUX_UA);
    setOverrides([{ action: "close-tab", key: "Ctrl+Alt+Q" }]);
    expect(closeLiveSessionConfirmHelp()).toContain("(e.g. Ctrl+Alt+Q).");
    unbindAction("close-tab");
    expect(closeLiveSessionConfirmHelp()).toContain("close-group shortcuts. Mouse closes");
  });

  it("names the editor's Find as Cmd+F on macOS and Ctrl+F elsewhere", () => {
    setUserAgent(MAC_UA);
    expect(modKeyAccelerator("F")).toBe("Cmd+F");
    setUserAgent(LINUX_UA);
    expect(modKeyAccelerator("F")).toBe("Ctrl+F");
  });
});

/** Every non-test source file under `app/src/`. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name)) return [];
    return [path];
  });
}

/** The source with its comments blanked, so only code and strings remain. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("no hand-written Cmd/Ctrl key in user-facing text (#7188)", () => {
  it("leaves no literal Cmd/Ctrl or Ctrl/Cmd outside comments", () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
    // localKeys renders its own Ctrl/Cmd key caps per platform.
    const allowed = new Set([join("services", "localKeys.ts")]);
    const offenders = sourceFiles(srcDir)
      .filter((file) => !allowed.has(relative(srcDir, file)))
      .filter((file) => /Cmd\/Ctrl|Ctrl\/Cmd/.test(withoutComments(readFileSync(file, "utf8"))))
      .map((file) => relative(srcDir, file).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });
});
