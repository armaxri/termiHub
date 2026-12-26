/**
 * Planning a keyboard-shortcuts import (#8911): the file's platform, the
 * Cmd/Ctrl conversion, and the checks every entry passes before it is applied
 * — unknown actions, keys the recorder refuses and keys another action holds
 * are listed and never applied, and the count is what was applied.
 *
 * jsdom's user agent is neither macOS nor Windows, so these run as Linux
 * unless a test switches the platform.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyKeybindingImport,
  convertKeybindingEntries,
  importResultText,
  modifierConversionFor,
  parseKeybindingFile,
  planKeybindingImport,
  serializeKeybindings,
} from "./keybindingIo";
import { clearOverrides, getEffectiveCombo, getOverrides, setOverride } from "./keybindings";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function useUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

describe("keybinding import planning (#8911)", () => {
  beforeEach(() => clearOverrides());
  afterEach(() => {
    clearOverrides();
    if (originalUserAgent) {
      Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
    } else {
      delete (window.navigator as { userAgent?: string }).userAgent;
    }
  });

  describe("platform field", () => {
    it("writes the exporting platform into the file", () => {
      useUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
      expect(JSON.parse(serializeKeybindings([])).platform).toBe("mac");
      useUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      expect(JSON.parse(serializeKeybindings([])).platform).toBe("windows");
    });

    it("reads the platform back with the bindings", () => {
      const json = serializeKeybindings([{ action: "close-tab", key: "Cmd+q" }], "mac");
      expect(parseKeybindingFile(json)).toEqual({
        platform: "mac",
        bindings: [{ action: "close-tab", key: "Cmd+q" }],
      });
    });

    it("still imports an old file without a platform field", () => {
      const json = JSON.stringify({
        version: 1,
        bindings: [{ action: "close-tab", key: "Ctrl+Alt+q" }],
      });
      const file = parseKeybindingFile(json);
      expect(file.platform).toBeNull();
      expect(modifierConversionFor(file.platform, "linux")).toBeNull();

      const plan = planKeybindingImport(file.bindings);
      expect(applyKeybindingImport(plan)).toBe(1);
      expect(getOverrides()).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    });

    it("reads an unknown platform value as none rather than failing", () => {
      const json = JSON.stringify({ version: 1, platform: "beos", bindings: [] });
      expect(parseKeybindingFile(json).platform).toBeNull();
    });
  });

  describe("Cmd/Ctrl conversion", () => {
    it("converts only between macOS and the other platforms", () => {
      expect(modifierConversionFor("mac", "linux")).toBe("cmd-to-ctrl");
      expect(modifierConversionFor("mac", "windows")).toBe("cmd-to-ctrl");
      expect(modifierConversionFor("linux", "mac")).toBe("ctrl-to-cmd");
      expect(modifierConversionFor("windows", "linux")).toBeNull();
      expect(modifierConversionFor("mac", "mac")).toBeNull();
    });

    it("maps a Mac export's Cmd to Ctrl when imported on Linux", () => {
      const json = serializeKeybindings([{ action: "close-tab", key: "Cmd+Alt+q" }], "mac");
      const file = parseKeybindingFile(json);
      const conversion = modifierConversionFor(file.platform);
      expect(conversion).toBe("cmd-to-ctrl");

      const plan = planKeybindingImport(convertKeybindingEntries(file.bindings, conversion!));
      applyKeybindingImport(plan);
      expect(getEffectiveCombo("close-tab")).toEqual({ key: "q", ctrl: true, alt: true });
    });

    it("turns a repeat of the source platform's default into this one's", () => {
      // The Mac default Cmd+B is Ctrl+Shift+B here, not Ctrl+B (tmux's prefix).
      const entries = convertKeybindingEntries(
        [{ action: "toggle-sidebar", key: "Cmd+b" }],
        "cmd-to-ctrl"
      );
      expect(entries).toEqual([{ action: "toggle-sidebar", key: "Ctrl+Shift+B" }]);
    });

    it("maps Ctrl to Cmd for a Linux file on a Mac and keeps unbinds", () => {
      const entries = convertKeybindingEntries(
        [
          { action: "close-tab", key: "Ctrl+Alt+q" },
          { action: "open-settings", key: "" },
        ],
        "ctrl-to-cmd"
      );
      expect(entries).toEqual([
        { action: "close-tab", key: "Alt+Cmd+q" },
        { action: "open-settings", key: "" },
      ]);
    });
  });

  describe("checks before anything changes", () => {
    it("skips unknown actions, refused keys and conflicts, and applies the rest", () => {
      setOverride("open-settings", { key: "y", ctrl: true, alt: true });
      const before = getOverrides();
      const plan = planKeybindingImport([
        { action: "close-tab", key: "Ctrl+Alt+q" },
        { action: "no-such-action", key: "Ctrl+Alt+z" },
        // A plain function key on an action that fires in a terminal (#4773).
        { action: "new-terminal", key: "F5" },
        // Ctrl+Shift+B is Toggle sidebar's default.
        { action: "open-settings", key: "Ctrl+Shift+B" },
      ]);

      // Planning changes nothing.
      expect(getOverrides()).toEqual(before);
      expect(plan.changes.map((c) => c.entry.action)).toEqual(["close-tab"]);
      expect(plan.conflicts).toMatchObject([
        { entry: { action: "open-settings" }, other: "toggle-sidebar" },
      ]);
      expect(plan.skipped.map((s) => [s.entry.action, s.reason])).toEqual([
        ["no-such-action", "unknown-action"],
        ["new-terminal", "terminal-key"],
      ]);

      const applied = applyKeybindingImport(plan);
      expect(applied).toBe(1);
      expect(getOverrides()).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
      expect(getEffectiveCombo("toggle-sidebar")).toEqual({ key: "B", ctrl: true, shift: true });
      expect(importResultText(applied, 4 - applied)).toBe("Imported 1 shortcut, skipped 3");
    });

    it("skips a key without Ctrl, Alt or Cmd on an action that fires while typing (#9142)", () => {
      const plan = planKeybindingImport([
        { action: "new-terminal", key: "n" },
        { action: "close-tab", key: "Space" },
        { action: "open-settings", key: "Shift+N" },
      ]);
      expect(plan.changes).toEqual([]);
      expect(plan.skipped.map((s) => [s.entry.action, s.reason])).toEqual([
        ["new-terminal", "no-modifier"],
        ["close-tab", "no-modifier"],
        ["open-settings", "no-modifier"],
      ]);
      expect(plan.skipped[0].text).toMatch(/^N on its own would fire while you type\. Add Ctrl/);
    });

    it("keeps the first of two entries on one key", () => {
      const plan = planKeybindingImport([
        { action: "close-tab", key: "Ctrl+Alt+q" },
        { action: "open-settings", key: "Ctrl+Alt+q" },
      ]);
      expect(plan.changes.map((c) => c.entry.action)).toEqual(["close-tab"]);
      expect(plan.conflicts.map((c) => [c.entry.action, c.other])).toEqual([
        ["open-settings", "close-tab"],
      ]);
    });

    it("skips a chord a modifier-only action refuses", () => {
      const plan = planKeybindingImport([
        { action: "release-remote-desktop-keyboard", key: "Ctrl+k" },
      ]);
      expect(plan.skipped.map((s) => s.reason)).toEqual(["unusable"]);
      expect(applyKeybindingImport(plan)).toBe(0);
    });

    it("gives a taken conflict its key and counts it", () => {
      const plan = planKeybindingImport([{ action: "open-settings", key: "Ctrl+Shift+B" }]);
      const applied = applyKeybindingImport(plan, new Set(["open-settings"]));
      expect(applied).toBe(1);
      expect(getEffectiveCombo("open-settings")).toEqual({ key: "B", ctrl: true, shift: true });
      expect(getEffectiveCombo("toggle-sidebar")).not.toEqual({
        key: "B",
        ctrl: true,
        shift: true,
      });
    });

    it("lists custom bindings the file does not set as back to default", () => {
      setOverride("open-settings", { key: "y", ctrl: true, alt: true });
      const plan = planKeybindingImport([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
      expect(plan.backToDefault.map((b) => b.entry.action)).toEqual(["open-settings"]);
    });
  });

  it("words the result without a skipped part when nothing was skipped", () => {
    expect(importResultText(2, 0)).toBe("Imported 2 shortcuts");
  });
});
