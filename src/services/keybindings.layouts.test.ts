/**
 * Text size and interface size keys on non-US layouts (#6769, follow-up to
 * #6754). Every event below uses the real `key`/`code` pair the layout
 * produces, as a browser reports it.
 *
 * German QWERTZ: "+" is its own key where US has "]" (code BracketRight) and
 * Shift on it types "*"; "-" sits where US has "/" (Slash); "=" is Shift+0.
 * French AZERTY (PC): "=" / "+" on Equal, "-" on Digit6, digits need Shift.
 * French (Mac): "=" / "+" on Slash, "-" / "_" on Equal.
 * Swiss German QWERTZ: "+" is Shift+1, "*" is Shift+3, "-" / "_" on Slash.
 * Numpad: "+" on NumpadAdd and "-" on NumpadSubtract on every layout.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOverrides,
  findMatchingAction,
  isShellReservedKey,
  setOverrides,
  unbindAction,
} from "./keybindings";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

type Mods = { ctrl?: boolean; shift?: boolean; meta?: boolean; alt?: boolean };

function press(code: string, key: string, mods: Mods = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    code,
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
  });
}

const CTRL: Mods = { ctrl: true };
const CTRL_SHIFT: Mods = { ctrl: true, shift: true };
const CMD: Mods = { meta: true };
const CMD_SHIFT: Mods = { meta: true, shift: true };

beforeEach(() => {
  clearOverrides();
  setUserAgent(LINUX);
});

afterEach(() => {
  clearOverrides();
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  else delete (window.navigator as { userAgent?: string }).userAgent;
});

describe("German layout, Windows/Linux", () => {
  it.each<[string, string, string, string, Mods]>([
    ["Ctrl++", "increase-terminal-text", "BracketRight", "+", CTRL],
    ["Ctrl+-", "decrease-terminal-text", "Slash", "-", CTRL],
    ["Ctrl+0", "reset-terminal-text", "Digit0", "0", CTRL],
    ["Ctrl+Shift++ (types *)", "zoom-in", "BracketRight", "*", CTRL_SHIFT],
    ["Ctrl+Shift+- (types _)", "zoom-out", "Slash", "_", CTRL_SHIFT],
    ["Ctrl+Shift+0 (types =)", "zoom-reset", "Digit0", "=", CTRL_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });

  it("Ctrl+Shift++ is not held back for the shell", () => {
    expect(isShellReservedKey(press("BracketRight", "*", CTRL_SHIFT))).toBe(false);
  });

  it("Ctrl+Shift++ follows a rebind of the interface size", () => {
    setOverrides([{ action: "zoom-in", key: "Ctrl+Alt+I" }]);
    expect(findMatchingAction(press("BracketRight", "*", CTRL_SHIFT))).toBeNull();
  });

  it("Ctrl+Shift++ does nothing once the interface size is unbound", () => {
    unbindAction("zoom-in");
    expect(findMatchingAction(press("BracketRight", "*", CTRL_SHIFT))).toBeNull();
  });
});

describe("German layout, macOS", () => {
  beforeEach(() => setUserAgent(MAC));

  it.each<[string, string, string, string, Mods]>([
    ["Cmd++", "increase-terminal-text", "BracketRight", "+", CMD],
    ["Cmd+-", "decrease-terminal-text", "Slash", "-", CMD],
    ["Cmd+0", "reset-terminal-text", "Digit0", "0", CMD],
    ["Cmd+Shift++ (types *)", "zoom-in", "BracketRight", "*", CMD_SHIFT],
    ["Cmd+Shift+- (types _)", "zoom-out", "Slash", "_", CMD_SHIFT],
    ["Cmd+Shift+0 (types =)", "zoom-reset", "Digit0", "=", CMD_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });
});

describe("other layouts with an unshifted + key", () => {
  it.each([
    ["Spanish / Italian", "BracketRight"],
    ["Portuguese", "BracketLeft"],
  ])("%s: Ctrl+Shift++ (types *) increases the interface size", (_name, code) => {
    expect(findMatchingAction(press(code, "*", CTRL_SHIFT))).toBe("zoom-in");
    expect(findMatchingAction(press(code, "+", CTRL))).toBe("increase-terminal-text");
  });
});

describe("French AZERTY, Windows/Linux", () => {
  it.each<[string, string, string, string, Mods]>([
    ["Ctrl+=", "increase-terminal-text", "Equal", "=", CTRL],
    ["Ctrl+-", "decrease-terminal-text", "Digit6", "-", CTRL],
    ["Ctrl+0 (types à)", "reset-terminal-text", "Digit0", "à", CTRL],
    ["Ctrl+Shift+= (types +)", "zoom-in", "Equal", "+", CTRL_SHIFT],
    ["Ctrl+Shift+0 (types 0)", "zoom-reset", "Digit0", "0", CTRL_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });

  it("leaves Ctrl+Shift+6 (the '-' key with Shift) to the terminal, where it types Ctrl+^", () => {
    expect(findMatchingAction(press("Digit6", "6", CTRL_SHIFT))).toBeNull();
  });

  it("leaves Ctrl+_ (the 8 key, Ctrl+_ is readline undo) to the terminal", () => {
    expect(findMatchingAction(press("Digit8", "_", CTRL))).toBeNull();
  });

  // No main-block key decreases the interface size here (#6783): the numpad does.
  it.each<[string, string, string, string, Mods]>([
    ["Ctrl+Shift+Numpad-", "zoom-out", "NumpadSubtract", "-", CTRL_SHIFT],
    ["Ctrl+Numpad-", "decrease-terminal-text", "NumpadSubtract", "-", CTRL],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });
});

describe("French, macOS", () => {
  beforeEach(() => setUserAgent(MAC));

  it.each<[string, string, string, string, Mods]>([
    ["Cmd+=", "increase-terminal-text", "Slash", "=", CMD],
    ["Cmd+-", "decrease-terminal-text", "Equal", "-", CMD],
    ["Cmd+Shift+= (types +)", "zoom-in", "Slash", "+", CMD_SHIFT],
    ["Cmd+Shift+- (types _)", "zoom-out", "Equal", "_", CMD_SHIFT],
    ["Cmd+Shift+0 (types 0)", "zoom-reset", "Digit0", "0", CMD_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });
});

describe("Swiss German QWERTZ", () => {
  it.each<[string, string, string, string, Mods]>([
    // "+" needs Shift here, so Ctrl+Shift+1 is the natural Ctrl++ (#6782).
    ["Ctrl++ (Shift+1 types +)", "increase-terminal-text", "Digit1", "+", CTRL_SHIFT],
    ["Ctrl+Numpad+", "increase-terminal-text", "NumpadAdd", "+", CTRL],
    ["Ctrl+Shift+Numpad+", "zoom-in", "NumpadAdd", "+", CTRL_SHIFT],
    ["Ctrl+Shift+- (types _)", "zoom-out", "Slash", "_", CTRL_SHIFT],
    ["Ctrl+Shift+0 (types =)", "zoom-reset", "Digit0", "=", CTRL_SHIFT],
    ["Ctrl+-", "decrease-terminal-text", "Slash", "-", CTRL],
    ["Ctrl+0", "reset-terminal-text", "Digit0", "0", CTRL],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });

  it("Ctrl+Shift+3 (types *) is not taken for the interface size", () => {
    expect(findMatchingAction(press("Digit3", "*", CTRL_SHIFT))).toBeNull();
  });

  it("Ctrl++ does not fall back to the interface size once the text size is unbound", () => {
    unbindAction("increase-terminal-text");
    expect(findMatchingAction(press("Digit1", "+", CTRL_SHIFT))).toBeNull();
  });

  it("Ctrl++ follows a rebind of the terminal text size", () => {
    setOverrides([{ action: "increase-terminal-text", key: "Ctrl+Alt+T" }]);
    expect(findMatchingAction(press("Digit1", "+", CTRL_SHIFT))).toBeNull();
  });

  it("a binding the user set to Ctrl+Shift+1 still fires from that key", () => {
    setOverrides([{ action: "zoom-in", key: "Ctrl+Shift+1" }]);
    expect(findMatchingAction(press("Digit1", "+", CTRL_SHIFT))).toBe("zoom-in");
  });

  it("Ctrl++ is not held back for the shell", () => {
    expect(isShellReservedKey(press("Digit1", "+", CTRL_SHIFT))).toBe(false);
  });
});

describe("Swiss German QWERTZ, macOS", () => {
  beforeEach(() => setUserAgent(MAC));

  it.each<[string, string, string, string, Mods]>([
    ["Cmd++ (Shift+1 types +)", "increase-terminal-text", "Digit1", "+", CMD_SHIFT],
    ["Cmd+-", "decrease-terminal-text", "Slash", "-", CMD],
    ["Cmd+Shift+- (types _)", "zoom-out", "Slash", "_", CMD_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });
});

describe("US layout keeps its keys", () => {
  it("Ctrl+Shift+= (types +) still increases the interface size", () => {
    expect(findMatchingAction(press("Equal", "+", CTRL_SHIFT))).toBe("zoom-in");
  });

  it("Ctrl+Shift+- (types _) still decreases the interface size", () => {
    expect(findMatchingAction(press("Minus", "_", CTRL_SHIFT))).toBe("zoom-out");
  });

  it("Ctrl+Shift+8 (types *) does not change the interface size", () => {
    expect(findMatchingAction(press("Digit8", "*", CTRL_SHIFT))).not.toBe("zoom-in");
  });

  it("Ctrl+Shift+] (types }) does not change the interface size", () => {
    expect(findMatchingAction(press("BracketRight", "}", CTRL_SHIFT))).not.toBe("zoom-in");
  });

  it("Ctrl+] stays reserved for the shell", () => {
    expect(isShellReservedKey(press("BracketRight", "]", CTRL))).toBe(true);
  });
});
