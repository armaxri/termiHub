/**
 * Keys two actions share (#8910): a Reset to default, a new default from an
 * update or an import can put two actions on one key without a recording, and
 * then only the first declared one ever fires.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  checkResetConflict,
  clearOverrides,
  findKeybindingCollisions,
  getDefaultCombo,
  serializeBinding,
  setOverride,
} from "./keybindings";
import type { KeyCombo } from "@/types/keybindings";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";

const SIDEBAR_KEY: KeyCombo = { key: "B", ctrl: true, shift: true };

function useUserAgent(ua: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
}

beforeEach(() => {
  useUserAgent(LINUX_UA);
  clearOverrides();
});
afterEach(() => {
  clearOverrides();
  vi.restoreAllMocks();
});

describe("findKeybindingCollisions (#8910)", () => {
  it.each([
    ["Windows/Linux", LINUX_UA],
    ["macOS", MAC_UA],
  ])("finds none in the shipped defaults on %s", (_name, ua) => {
    useUserAgent(ua);
    expect([...findKeybindingCollisions().keys()]).toEqual([]);
  });

  it("marks both actions of a shared key, and names the first declared as the one that runs", () => {
    // Open settings takes Toggle sidebar's key: both now answer to Ctrl+Shift+B.
    setOverride("open-settings", SIDEBAR_KEY);
    const collisions = findKeybindingCollisions();
    expect(collisions.get("open-settings")).toEqual({
      others: ["toggle-sidebar"],
      winner: "toggle-sidebar",
    });
    expect(collisions.get("toggle-sidebar")).toEqual({
      others: ["open-settings"],
      winner: "toggle-sidebar",
    });
    expect(collisions.size).toBe(2);
  });

  it("detects a new default that matches a custom binding", () => {
    // The user's custom key for New window is what an update now ships as
    // Toggle sidebar's default: neither was recorded, yet they collide.
    const entries = [{ action: "new-window", key: serializeBinding(SIDEBAR_KEY) }];
    const collisions = findKeybindingCollisions(entries);
    expect(collisions.get("new-window")?.others).toEqual(["toggle-sidebar"]);
    expect(collisions.get("toggle-sidebar")?.others).toEqual(["new-window"]);
  });

  it("checks the given override set, not the active one", () => {
    setOverride("open-settings", SIDEBAR_KEY);
    expect(findKeybindingCollisions([]).size).toBe(0);
  });

  it("does not flag a file editor key a terminal also has (disjoint scopes)", () => {
    setOverride("editor-replace", { key: "f", ctrl: true, shift: true });
    setOverride("find-in-terminal", { key: "f", ctrl: true, shift: true });
    expect(findKeybindingCollisions().has("editor-replace")).toBe(false);
    expect(findKeybindingCollisions().has("find-in-terminal")).toBe(false);
  });

  it("an unbound action collides with nothing", () => {
    setOverride("toggle-sidebar", { key: "" });
    setOverride("open-settings", { key: "" });
    expect(findKeybindingCollisions().size).toBe(0);
  });
});

describe("checkResetConflict (#8910)", () => {
  it("is null when the default is free", () => {
    setOverride("toggle-sidebar", { key: "J", ctrl: true, shift: true });
    expect(checkResetConflict("toggle-sidebar")).toBeNull();
  });

  it("names the action that now holds the default", () => {
    // Ctrl+Shift+B was reassigned from Toggle sidebar to Open settings.
    setOverride("toggle-sidebar", { key: "J", ctrl: true, shift: true });
    setOverride("open-settings", SIDEBAR_KEY);
    expect(checkResetConflict("toggle-sidebar")).toEqual({
      combo: getDefaultCombo("toggle-sidebar"),
      other: "open-settings",
    });
  });
});
