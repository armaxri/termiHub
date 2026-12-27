/**
 * F-keys on a Mac keyboard (#9411). The top row sends media keys (brightness,
 * Do Not Disturb, …) unless fn is held, so Cmd+F6, the only way out of a
 * focused terminal, did nothing there. Cmd+Esc / Cmd+Shift+Esc now do the same
 * without fn, and hints that show an F-key on macOS say it takes fn.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BINDINGS,
  bindingNeedsFn,
  clearOverrides,
  findKeybindingCollisions,
  findMatchingAction,
  fnKeyNote,
  formatActionBindings,
  getActionAccelerator,
  getFnFreeAccelerator,
  isFunctionKey,
  isShellReservedKey,
  setOverride,
} from "./keybindings";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

function press(key: string, mods: { meta?: boolean; shift?: boolean; ctrl?: boolean } = {}) {
  return new KeyboardEvent("keydown", {
    key,
    code: key,
    metaKey: mods.meta ?? false,
    shiftKey: mods.shift ?? false,
    ctrlKey: mods.ctrl ?? false,
  });
}

beforeEach(() => {
  clearOverrides();
  setUserAgent(MAC);
});

afterEach(() => {
  clearOverrides();
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  else delete (window.navigator as { userAgent?: string }).userAgent;
});

describe("a way out of the terminal without fn on macOS (#9411)", () => {
  it("Cmd+Esc and Cmd+Shift+Esc run the region keys that work in a terminal", () => {
    expect(findMatchingAction(press("Escape", { meta: true }))).toBe("focus-next-region-anywhere");
    expect(findMatchingAction(press("Escape", { meta: true, shift: true }))).toBe(
      "focus-prev-region-anywhere"
    );
  });

  it("Cmd+F6 still works", () => {
    expect(findMatchingAction(press("F6", { meta: true }))).toBe("focus-next-region-anywhere");
  });

  it("the shell never keeps Cmd+Esc", () => {
    expect(isShellReservedKey(press("Escape", { meta: true }))).toBe(false);
  });

  it("collides with no other macOS default", () => {
    expect([...findKeybindingCollisions().keys()]).toEqual([]);
  });

  it("no macOS default other than these binds Esc", () => {
    const esc = DEFAULT_BINDINGS.filter((b) =>
      [b.macDefault, ...(b.macAlternates ?? [])].some(
        (c) => c && !Array.isArray(c) && c.key === "Escape"
      )
    ).map((b) => b.action);
    expect(esc).toEqual(["focus-next-region-anywhere", "focus-prev-region-anywhere"]);
  });

  it("Windows/Linux keep Ctrl+F6 only: F-keys reach apps there", () => {
    setUserAgent(LINUX);
    expect(findMatchingAction(press("Escape", { meta: true }))).toBeNull();
    expect(formatActionBindings("focus-next-region-anywhere")).toBe("Ctrl+F6");
  });

  it("the hints name Cmd+Esc next to Cmd+F6", () => {
    expect(getActionAccelerator("focus-next-region-anywhere")).toBe("Cmd+F6 / Cmd+Esc");
    expect(formatActionBindings("focus-prev-region-anywhere")).toBe("Shift+Cmd+F6 / Shift+Cmd+Esc");
  });

  it("the one key to name is the one without fn", () => {
    expect(getFnFreeAccelerator("focus-next-region-anywhere")).toEqual({
      text: "Cmd+Esc",
      needsFn: false,
    });
    setOverride("focus-next-region-anywhere", { key: "F7", meta: true });
    expect(getFnFreeAccelerator("focus-next-region-anywhere")).toEqual({
      text: "Cmd+F7",
      needsFn: true,
    });
    setUserAgent(LINUX);
    clearOverrides();
    expect(getFnFreeAccelerator("focus-next-region-anywhere")).toEqual({
      text: "Ctrl+F6",
      needsFn: false,
    });
  });
});

describe("fn notes on macOS (#9411)", () => {
  it("knows the function keys", () => {
    expect(["F1", "F6", "F12", "F24"].every(isFunctionKey)).toBe(true);
    expect(["F", "F0", "F25", "f6", "Escape"].some(isFunctionKey)).toBe(false);
    expect(bindingNeedsFn([{ key: "k", meta: true }, { key: "F2" }])).toBe(true);
  });

  it("notes fn for F6 and F1", () => {
    expect(fnKeyNote("focus-next-region")).toBe("hold fn for F6 on a laptop keyboard");
    expect(fnKeyNote("focus-next-region-anywhere")).toBe("hold fn for F6 on a laptop keyboard");
    expect(fnKeyNote("show-shortcuts-outside-terminal")).toBe(
      "hold fn for F1 on a laptop keyboard"
    );
  });

  it("says nothing for keys without an F-key, nor on Windows/Linux", () => {
    expect(fnKeyNote("command-palette")).toBeNull();
    setUserAgent(LINUX);
    expect(fnKeyNote("focus-next-region")).toBeNull();
  });
});
