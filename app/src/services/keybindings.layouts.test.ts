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
import type { KeyCombo } from "@/types/keybindings";
import {
  DEFAULT_BINDINGS,
  LAYOUT_SAFE_PUNCTUATION,
  clearOverrides,
  findMatchingAction,
  formatActionBindings,
  getActionAccelerator,
  isLayoutSafeCombo,
  isShellReservedKey,
  plusKeyNote,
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
const ALT_SHIFT: Mods = { alt: true, shift: true };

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

describe("Split down on French AZERTY, Windows/Linux (#9415)", () => {
  it("Alt+Shift+- reports the digit 6 there and does not split down", () => {
    expect(findMatchingAction(press("Digit6", "6", ALT_SHIFT))).not.toBe("split-down");
  });

  it("Alt+Shift+O splits down", () => {
    expect(findMatchingAction(press("KeyO", "O", ALT_SHIFT))).toBe("split-down");
  });

  it("Alt+Shift+O is not held back for the shell", () => {
    expect(isShellReservedKey(press("KeyO", "O", ALT_SHIFT))).toBe(false);
  });

  it("Alt+Shift+- still splits down on US and German keyboards", () => {
    expect(findMatchingAction(press("Minus", "_", ALT_SHIFT))).toBe("split-down");
    expect(findMatchingAction(press("Slash", "_", ALT_SHIFT))).toBe("split-down");
  });

  it("a rebind replaces Alt+Shift+O too", () => {
    setOverrides([{ action: "split-down", key: "Ctrl+Alt+J" }]);
    expect(findMatchingAction(press("KeyO", "O", ALT_SHIFT))).toBeNull();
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

/**
 * Punctuation each layout types without Option/AltGr (Shift allowed), from the
 * printed key caps. Dead keys ("`", "´", "^", "~", "¨") report key "Dead" and
 * never match, so they are left out (#9410).
 */
const PUNCTUATION_WITHOUT_ALTGR: Record<string, string> = {
  US: ",.-_=+;:!?'\"()*/%&$<>[]{}\\|@#",
  "German (PC)": ",.-_=+;:!?'\"()*/%&$<>#§°ß",
  "German (Mac)": ",.-_=+;:!?'\"()*/%&$<>#§°ß",
  "French AZERTY (PC)": ",.-_=+;:!?'\"()*/%&$<>§°²£µùéèçà",
  "French (Mac)": ",.-_=+;:!?'\"()*/%&$<>§°£ùéèçà@#",
};

/**
 * Punctuation on each layout's digit row, where Shift types the digit instead
 * (#9415). A Shift binding on one of these reports the digit and never matches:
 * Alt+Shift+- on French AZERTY (PC) reports key "6".
 */
const SHIFT_TYPES_DIGIT: Record<string, string> = {
  US: "",
  "German (PC)": "",
  "German (Mac)": "",
  "French AZERTY (PC)": "&é\"'(-è_çà",
  "French (Mac)": "&é\"'(§è!çà",
};

/** Whether `combo` can be pressed on every layout above. */
function pressableOnEveryLayout(combo: KeyCombo): boolean {
  const { key } = combo;
  // Modifier-only chords and named keys (Tab, F1, PageDown, ArrowLeft, …).
  if (key.length !== 1) return true;
  // Letters and digits match by physical key (event.code) on every layout.
  if (/^[a-z0-9]$/i.test(key)) return true;
  return Object.entries(PUNCTUATION_WITHOUT_ALTGR).every(
    ([layout, chars]) =>
      chars.includes(key) && !(combo.shift && SHIFT_TYPES_DIGIT[layout].includes(key))
  );
}

/**
 * Defaults whose only pressable key on some layout sits on the numpad, which
 * the guard does not model. Decrease interface size: Ctrl+Shift+- reports "6"
 * on French AZERTY (PC); Ctrl+Shift+Numpad- works there (#6783).
 */
const NUMPAD_ONLY_ON_SOME_LAYOUTS = ["zoom-out"];

function bindingPressable(binding: KeyCombo | KeyCombo[]): boolean {
  return Array.isArray(binding)
    ? binding.every(pressableOnEveryLayout)
    : pressableOnEveryLayout(binding);
}

describe("every default can be pressed on US, German and French keyboards (#9410)", () => {
  const platforms = [
    ["macOS", "macDefault", "macAlternates"],
    ["Windows/Linux", "winLinuxDefault", "winLinuxAlternates"],
  ] as const;

  it.each(platforms)("%s: each bound action has a layout-safe binding", (_p, def, alts) => {
    const unpressable = DEFAULT_BINDINGS.filter((b) => b.configurable && b[def])
      .filter((b) => !NUMPAD_ONLY_ON_SOME_LAYOUTS.includes(b.action))
      .filter((b) => ![b[def]!, ...(b[alts] ?? [])].some(bindingPressable))
      .map((b) => b.action);
    expect(unpressable).toEqual([]);
  });

  it("the guard flags a Shift binding whose key types a digit on French AZERTY (#9415)", () => {
    expect(pressableOnEveryLayout({ key: "-", alt: true, shift: true })).toBe(false);
    expect(pressableOnEveryLayout({ key: "-", ctrl: true })).toBe(true);
  });

  it("isLayoutSafeCombo agrees: Shift on a digit-row key is not layout-safe (#9415)", () => {
    expect(isLayoutSafeCombo({ key: "-", alt: true, shift: true })).toBe(false);
    expect(isLayoutSafeCombo({ key: "(", ctrl: true, shift: true })).toBe(false);
    expect(isLayoutSafeCombo({ key: "-", ctrl: true })).toBe(true);
    expect(isLayoutSafeCombo({ key: "=", ctrl: true, shift: true })).toBe(true);
  });

  it("LAYOUT_SAFE_PUNCTUATION names only keys every layout types without AltGr", () => {
    const unsafe = [...LAYOUT_SAFE_PUNCTUATION].filter(
      (key) => !pressableOnEveryLayout({ key, meta: true })
    );
    expect(unsafe).toEqual([]);
  });
});

describe("layout-safe alternates, German layout, Windows/Linux (#9410)", () => {
  it.each<[string, string, string, string, Mods]>([
    ["Alt+Shift+N", "new-terminal", "KeyN", "N", ALT_SHIFT],
    ["Alt+Shift+D", "split-right", "KeyD", "D", ALT_SHIFT],
    ["Alt+Shift+- (types _)", "split-down", "Slash", "_", ALT_SHIFT],
    ["Ctrl+Shift+PageDown", "next-tab-group", "PageDown", "PageDown", CTRL_SHIFT],
    ["Ctrl+Shift+PageUp", "prev-tab-group", "PageUp", "PageUp", CTRL_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });

  it("the alternates are not held back for the shell", () => {
    expect(isShellReservedKey(press("KeyN", "N", ALT_SHIFT))).toBe(false);
    expect(isShellReservedKey(press("KeyD", "D", ALT_SHIFT))).toBe(false);
    expect(isShellReservedKey(press("PageDown", "PageDown", CTRL_SHIFT))).toBe(false);
  });

  it("a rebind replaces the alternate too", () => {
    setOverrides([{ action: "new-terminal", key: "Ctrl+Alt+N" }]);
    expect(findMatchingAction(press("KeyN", "N", ALT_SHIFT))).toBeNull();
    expect(getActionAccelerator("new-terminal")).toBe("Ctrl+Alt+N");
  });
});

describe("layout-safe alternates, German layout, macOS (#9410)", () => {
  beforeEach(() => setUserAgent(MAC));

  it.each<[string, string, string, string, Mods]>([
    ["Cmd+T", "new-terminal", "KeyT", "t", CMD],
    ["Cmd+D", "split-right", "KeyD", "d", CMD],
    ["Cmd+Shift+D", "split-down", "KeyD", "D", CMD_SHIFT],
    ["Cmd+Shift+PageDown", "next-tab-group", "PageDown", "PageDown", CMD_SHIFT],
    ["Cmd+Shift+PageUp", "prev-tab-group", "PageUp", "PageUp", CMD_SHIFT],
  ])("%s runs %s", (_name, action, code, key, mods) => {
    expect(findMatchingAction(press(code, key, mods))).toBe(action);
  });

  it("the default Cmd+Shift+` (a dead key on German) still runs New terminal on US", () => {
    expect(findMatchingAction(press("Backquote", "~", CMD_SHIFT))).toBe("new-terminal");
  });
});

describe("hints name a key every layout can press (#9410)", () => {
  const UA: Record<string, string> = { Linux: LINUX, macOS: MAC };

  it.each<[string, string, string]>([
    ["new-terminal", "Linux", "Ctrl+Shift+` / Shift+Alt+N"],
    ["split-right", "Linux", "Shift+Alt+\\ / Shift+Alt+D"],
    ["split-down", "Linux", "Shift+Alt+- / Shift+Alt+O"],
    ["next-tab-group", "Linux", "Ctrl+Shift+] / Ctrl+Shift+PageDown"],
    ["prev-tab-group", "Linux", "Ctrl+Shift+[ / Ctrl+Shift+PageUp"],
    ["new-terminal", "macOS", "Shift+Cmd+` / Cmd+T"],
    ["split-right", "macOS", "Cmd+\\ / Cmd+D"],
    ["split-down", "macOS", "Shift+Cmd+\\ / Shift+Cmd+D"],
    ["next-tab-group", "macOS", "Shift+Cmd+] / Shift+Cmd+PageDown"],
    ["prev-tab-group", "macOS", "Shift+Cmd+[ / Shift+Cmd+PageUp"],
  ])("%s on %s: the accelerator adds the layout-safe alternate", (action, platform, text) => {
    setUserAgent(UA[platform]);
    expect(getActionAccelerator(action)).toBe(text);
    expect(formatActionBindings(action)).toBe(text);
  });

  it("a layout-safe primary keeps its short hint", () => {
    setUserAgent(MAC);
    expect(getActionAccelerator("command-palette")).toBe("Cmd+P");
    expect(getActionAccelerator("split-down")).not.toBeNull();
    setUserAgent(LINUX);
    expect(getActionAccelerator("decrease-terminal-text")).toBe("Ctrl+-");
  });

  it("the terminal text size names the + key of German and other layouts", () => {
    expect(plusKeyNote("increase-terminal-text")).toBe(
      "also Ctrl++ on keyboards with their own + key"
    );
    setUserAgent(MAC);
    expect(plusKeyNote("increase-terminal-text")).toBe(
      "also Cmd++ on keyboards with their own + key"
    );
  });

  it("no + note for Shift+= (interface size), other actions or a rebind away from =", () => {
    expect(plusKeyNote("zoom-in")).toBeNull();
    expect(plusKeyNote("decrease-terminal-text")).toBeNull();
    setOverrides([{ action: "increase-terminal-text", key: "Ctrl+Alt+I" }]);
    expect(plusKeyNote("increase-terminal-text")).toBeNull();
  });
});
