import { describe, it, expect } from "vitest";
import {
  isSettingsFindKey,
  settingsNoResultsTitle,
  settingsSearchAnnouncement,
} from "./settingsSearchA11y";

describe("settingsSearchAnnouncement (#7174)", () => {
  it("names both counts when settings and shortcuts match", () => {
    expect(settingsSearchAnnouncement("font", 3, 2)).toBe("3 settings and 2 shortcuts match");
    expect(settingsSearchAnnouncement("font", 1, 1)).toBe("1 setting and 1 shortcut match");
  });

  it("leaves out a count that is zero", () => {
    expect(settingsSearchAnnouncement("font", 4, 0)).toBe("4 settings match");
    expect(settingsSearchAnnouncement("font", 1, 0)).toBe("1 setting matches");
    expect(settingsSearchAnnouncement("split", 0, 2)).toBe("2 shortcuts match");
    expect(settingsSearchAnnouncement("split", 0, 1)).toBe("1 shortcut matches");
  });

  it("says nothing matched, naming the query", () => {
    expect(settingsSearchAnnouncement("  zzz ", 0, 0)).toBe(
      "No settings or shortcuts match “zzz”."
    );
  });

  it("is empty for an empty query", () => {
    expect(settingsSearchAnnouncement("   ", 0, 0)).toBe("");
  });
});

describe("nothing found is said once, as shown (#9230)", () => {
  it("announces the empty state's own title", () => {
    for (const query of ["zzz", "changed", "changed zzz"]) {
      expect(settingsSearchAnnouncement(query, 0, 0)).toBe(settingsNoResultsTitle(query));
    }
    expect(settingsSearchAnnouncement("changed", 0, 0)).toBe("Every setting is at its default.");
  });
});

describe("isSettingsFindKey (#7174)", () => {
  const key = (init: Partial<KeyboardEventInit> & { key: string; code?: string }) =>
    new KeyboardEvent("keydown", { code: "KeyF", ...init });

  it("is Cmd+F on macOS and Ctrl+F elsewhere", () => {
    expect(isSettingsFindKey(key({ key: "f", metaKey: true }), true)).toBe(true);
    expect(isSettingsFindKey(key({ key: "f", ctrlKey: true }), true)).toBe(false);
    expect(isSettingsFindKey(key({ key: "f", ctrlKey: true }), false)).toBe(true);
    expect(isSettingsFindKey(key({ key: "f", metaKey: true }), false)).toBe(false);
  });

  it("ignores Shift and Alt variants and other keys", () => {
    expect(isSettingsFindKey(key({ key: "F", ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isSettingsFindKey(key({ key: "f", ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isSettingsFindKey(key({ key: "g", code: "KeyG", ctrlKey: true }), false)).toBe(false);
    expect(isSettingsFindKey(key({ key: "f" }), false)).toBe(false);
  });

  it("matches the physical F key on a layout where it types another letter", () => {
    expect(isSettingsFindKey(key({ key: "а", ctrlKey: true }), false)).toBe(true);
  });
});
