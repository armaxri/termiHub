/**
 * Keyboard shortcuts restored from a backup (#8935) pass the same conversion
 * and checks as an Import shortcuts file (#8911).
 *
 * jsdom's user agent is neither macOS nor Windows, so the platform is Linux
 * unless a test passes another one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppSettings } from "@/types/connection";
import {
  checkRestoredKeybindings,
  restoredKeybindingsReport,
  settleRestoredKeybindings,
} from "./restoredKeybindings";
import { clearOverrides } from "./keybindings";

describe("restored keyboard shortcuts (#8935)", () => {
  beforeEach(() => clearOverrides());
  afterEach(() => clearOverrides());

  it("converts a Mac backup's Cmd to Ctrl on Linux and says so", () => {
    const result = checkRestoredKeybindings([{ action: "close-tab", key: "Cmd+Alt+q" }], "mac");
    expect(result.conversion).toBe("cmd-to-ctrl");
    expect(result.entries).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    const report = restoredKeybindingsReport(result);
    expect(report?.title).toBe("Restored 1 shortcut");
    expect(report?.description).toContain("Cmd is now Ctrl");
    expect(report?.level).toBe("info");
  });

  it("converts a Linux backup's Ctrl to Cmd on a Mac", () => {
    const result = checkRestoredKeybindings(
      [{ action: "close-tab", key: "Ctrl+Alt+q" }],
      "linux",
      "mac"
    );
    expect(result.conversion).toBe("ctrl-to-cmd");
    expect(result.entries).toEqual([{ action: "close-tab", key: "Alt+Cmd+q" }]);
  });

  it("skips and reports unknown actions, refused keys and conflicts", () => {
    const result = checkRestoredKeybindings(
      [
        { action: "close-tab", key: "Cmd+Alt+q" },
        { action: "no-such-action", key: "Cmd+Alt+z" },
        // A plain function key on an action that fires in a terminal (#4773).
        { action: "new-terminal", key: "F5" },
        // Ctrl+Shift+B is Toggle sidebar's default here.
        { action: "open-settings", key: "Ctrl+Shift+B" },
      ],
      "mac"
    );
    expect(result.entries).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    const report = restoredKeybindingsReport(result);
    expect(report?.description).toContain("Skipped 3 shortcuts");
    expect(report?.level).toBe("warning");
    expect(report?.details).toHaveLength(3);
    expect(report?.details.join("\n")).toContain("No such action in this version.");
    expect(report?.details.join("\n")).toContain("already used by Toggle sidebar");
  });

  it("keeps an old backup's shortcuts without a platform and flags Cmd ones", () => {
    const entries = [
      { action: "close-tab", key: "Ctrl+Alt+q" },
      { action: "open-settings", key: "Cmd+Alt+y" },
    ];
    const result = checkRestoredKeybindings(entries, undefined);
    expect(result.conversion).toBeNull();
    expect(result.entries).toEqual(entries);
    expect(result.unknownPlatformMeta).toBe(1);
    const report = restoredKeybindingsReport(result);
    expect(report?.description).toContain("1 shortcut uses Cmd");
    // The Cmd ones are named, so the user need not search the table (#8988).
    expect(report?.details).toHaveLength(1);
    expect(report?.details[0]).toMatch(
      /^Open settings: .* — Cmd in the backup, the Windows or Super key here\.$/
    );
    expect(report?.level).toBe("warning");
  });

  it("says nothing when shortcuts come back unchanged", () => {
    const result = checkRestoredKeybindings([{ action: "close-tab", key: "Ctrl+Alt+q" }], "linux");
    expect(result.entries).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    expect(restoredKeybindingsReport(result)).toBeNull();
  });

  it("stores only the kept entries and clears the restore mark", () => {
    const settings = {
      theme: "dark",
      keybindingOverrides: [{ action: "no-such-action", key: "Cmd+z" }],
      pendingKeybindingRestore: { platform: "mac" },
    } as unknown as AppSettings;
    const settled = settleRestoredKeybindings(settings, [
      { action: "close-tab", key: "Ctrl+Alt+q" },
    ]);
    expect(settled.pendingKeybindingRestore).toBeUndefined();
    expect("pendingKeybindingRestore" in settled).toBe(false);
    expect(settled.keybindingOverrides).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    expect(settleRestoredKeybindings(settings, []).keybindingOverrides).toBeUndefined();
  });
});
