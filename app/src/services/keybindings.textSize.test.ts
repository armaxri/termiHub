/**
 * Terminal text size vs interface size shortcuts (#6754).
 *
 * Cmd/Ctrl + = / - / 0 change the focused terminal's text size, as in every
 * other terminal. The interface size moved to Cmd/Ctrl+Shift + = / - / 0. Both
 * pairs share their keys up to Shift, so an exact match (Shift as bound) must
 * win over the Shift-tolerant match that lets Ctrl+Shift+= ("+") reach a
 * Ctrl+= binding. On a German layout "+" is its own unshifted key and "="
 * needs Shift+0, so Ctrl++ must reach the text size and Ctrl+Shift+0 the
 * interface reset.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOverrides,
  DEFAULT_BINDINGS,
  findMatchingAction,
  getEffectiveCombo,
  isShellReservedKey,
  setOverrides,
  unbindAction,
} from "./keybindings";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

function press(
  code: string,
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean } = {}
): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    code,
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
  });
}

beforeEach(() => {
  clearOverrides();
  setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
});

afterEach(() => {
  clearOverrides();
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  else delete (window.navigator as { userAgent?: string }).userAgent;
});

describe("labels (#6754)", () => {
  const label = (action: string) => DEFAULT_BINDINGS.find((b) => b.action === action)?.label;

  it("names the interface size actions after what they change", () => {
    expect(label("zoom-in")).toBe("Increase interface size");
    expect(label("zoom-out")).toBe("Decrease interface size");
    expect(label("zoom-reset")).toBe("Reset interface size");
  });

  it("names the terminal text size actions", () => {
    expect(label("increase-terminal-text")).toBe("Increase terminal text size");
    expect(label("decrease-terminal-text")).toBe("Decrease terminal text size");
    expect(label("reset-terminal-text")).toBe("Reset terminal text size");
  });

  it("calls the panel zoom Maximize panel, so Zoom means nothing twice", () => {
    expect(label("zoom-panel")).toBe("Maximize panel");
  });
});

describe("US layout, Windows/Linux", () => {
  it.each([
    ["Equal", "=", "increase-terminal-text"],
    ["Minus", "-", "decrease-terminal-text"],
    ["Digit0", "0", "reset-terminal-text"],
  ])("Ctrl+%s changes the terminal text size", (code, key, action) => {
    expect(findMatchingAction(press(code, key, { ctrl: true }))).toBe(action);
  });

  it.each([
    ["Equal", "+", "zoom-in"],
    ["Minus", "_", "zoom-out"],
    ["Digit0", ")", "zoom-reset"],
  ])("Ctrl+Shift+%s changes the interface size, not the text size", (code, key, action) => {
    expect(findMatchingAction(press(code, key, { ctrl: true, shift: true }))).toBe(action);
  });

  it("still lets Ctrl+Shift+= reach the text size when the interface action is unbound", () => {
    unbindAction("zoom-in");
    expect(findMatchingAction(press("Equal", "+", { ctrl: true, shift: true }))).toBe(
      "increase-terminal-text"
    );
  });
});

describe("US layout, macOS", () => {
  beforeEach(() => setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"));

  it("Cmd+= changes the terminal text size and Cmd+Shift+= the interface size", () => {
    expect(findMatchingAction(press("Equal", "=", { meta: true }))).toBe("increase-terminal-text");
    expect(findMatchingAction(press("Equal", "+", { meta: true, shift: true }))).toBe("zoom-in");
  });

  it("Cmd+0 resets the text size and Cmd+Shift+0 the interface size", () => {
    expect(findMatchingAction(press("Digit0", "0", { meta: true }))).toBe("reset-terminal-text");
    expect(findMatchingAction(press("Digit0", ")", { meta: true, shift: true }))).toBe(
      "zoom-reset"
    );
  });
});

describe("German layout", () => {
  // The German "+" key sits where US has "]" (code BracketRight) and needs no
  // Shift; "=" is Shift+0; "-" sits where US has "/" (code Slash).
  it("Ctrl++ (its own unshifted key) increases the terminal text size", () => {
    expect(findMatchingAction(press("BracketRight", "+", { ctrl: true }))).toBe(
      "increase-terminal-text"
    );
  });

  it("Ctrl+- decreases the terminal text size", () => {
    expect(findMatchingAction(press("Slash", "-", { ctrl: true }))).toBe("decrease-terminal-text");
  });

  it("Ctrl+Shift+0 (which types =) resets the interface size instead of increasing it", () => {
    expect(findMatchingAction(press("Digit0", "=", { ctrl: true, shift: true }))).toBe(
      "zoom-reset"
    );
  });

  it("Ctrl++ is not held back for the shell as if it were Ctrl+]", () => {
    expect(isShellReservedKey(press("BracketRight", "+", { ctrl: true }))).toBe(false);
  });

  it("Ctrl+] on a US layout stays reserved for the shell", () => {
    expect(isShellReservedKey(press("BracketRight", "]", { ctrl: true }))).toBe(true);
  });
});

describe("bindings saved before the split (#6754)", () => {
  it("drops a stored interface binding that only repeats the old default", () => {
    setOverrides([
      { action: "zoom-in", key: "Ctrl+=" },
      { action: "zoom-out", key: "Ctrl+-" },
      { action: "zoom-reset", key: "Ctrl+0" },
    ]);
    expect(getEffectiveCombo("zoom-in")).toEqual({ key: "=", ctrl: true, shift: true });
    expect(findMatchingAction(press("Equal", "=", { ctrl: true }))).toBe("increase-terminal-text");
    expect(findMatchingAction(press("Digit0", "0", { ctrl: true }))).toBe("reset-terminal-text");
  });

  it("keeps a binding the user chose for the interface size", () => {
    setOverrides([{ action: "zoom-in", key: "Alt+=" }]);
    expect(getEffectiveCombo("zoom-in")).toEqual({ key: "=", alt: true });
    expect(findMatchingAction(press("Equal", "=", { ctrl: true }))).toBe("increase-terminal-text");
  });
});
