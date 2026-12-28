import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  serializeCombo,
  serializeBinding,
  parseCombo,
  parseBinding,
  eventMatchesCombo,
  findMatchingAction,
  isAppShortcut,
  getEffectiveCombo,
  setOverrides,
  clearOverrides,
  setOverride,
  checkConflict,
  getDefaultBindings,
  processKeyEvent,
  cancelChord,
  isChordPending,
  isShellReservedKey,
  isEventFromTerminal,
  DEFAULT_BINDINGS,
  unbindAction,
  isUnboundCombo,
  getOverrides,
  UNBOUND_COMBO,
  getActionScope,
  scopesAreDisjoint,
} from "./keybindings";
import { KeyBinding, KeyCombo } from "@/types/keybindings";

function makeKeyEvent(
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean; alt?: boolean } = {}
): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
  });
}

/**
 * Build an event that also carries a physical `code`, as every real browser /
 * webview event does. Lets a test simulate a non-US layout: the same physical
 * key (`code`) produces a different `key` character.
 */
function makeCodeKeyEvent(
  code: string,
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean; alt?: boolean } = {}
): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    code,
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
  });
}

describe("serializeCombo / parseCombo round-trip", () => {
  const cases: [KeyCombo, string][] = [
    [{ key: "c", meta: true }, "Cmd+c"],
    [{ key: "C", ctrl: true, shift: true }, "Ctrl+Shift+C"],
    [{ key: "Tab", ctrl: true }, "Ctrl+Tab"],
    [{ key: "ArrowRight", ctrl: true, alt: true }, "Ctrl+Alt+Right"],
    [{ key: "b", ctrl: true }, "Ctrl+b"],
    [{ key: " " }, "Space"],
  ];

  it.each(cases)("serializes %o to %s", (combo, expected) => {
    expect(serializeCombo(combo)).toBe(expected);
  });

  it("round-trips a combo through serialize → parse", () => {
    const original: KeyCombo = { key: "C", ctrl: true, shift: true };
    const serialized = serializeCombo(original);
    const parsed = parseCombo(serialized);
    expect(parsed.ctrl).toBe(true);
    expect(parsed.shift).toBe(true);
    expect(parsed.key).toBe("C");
  });
});

describe("serializeBinding / parseBinding", () => {
  it("serializes a single combo", () => {
    const combo: KeyCombo = { key: "b", ctrl: true };
    expect(serializeBinding(combo)).toBe("Ctrl+b");
  });

  it("serializes a chord (array of combos)", () => {
    const chord: KeyCombo[] = [
      { key: "k", ctrl: true },
      { key: "s", ctrl: true },
    ];
    expect(serializeBinding(chord)).toBe("Ctrl+k Ctrl+s");
  });

  it("round-trips a chord through serialize → parse", () => {
    const chord: KeyCombo[] = [
      { key: "k", ctrl: true },
      { key: "s", ctrl: true },
    ];
    const serialized = serializeBinding(chord);
    const parsed = parseBinding(serialized);
    expect(Array.isArray(parsed)).toBe(true);
    expect((parsed as KeyCombo[]).length).toBe(2);
  });
});

describe("eventMatchesCombo", () => {
  it("matches Ctrl+B", () => {
    const combo: KeyCombo = { key: "b", ctrl: true };
    const event = makeKeyEvent("b", { ctrl: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("does not match when modifier is wrong", () => {
    const combo: KeyCombo = { key: "b", ctrl: true };
    const event = makeKeyEvent("b", { meta: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  it("does not match when extra modifiers present", () => {
    const combo: KeyCombo = { key: "b", ctrl: true };
    const event = makeKeyEvent("b", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  it("matches case-insensitively", () => {
    const combo: KeyCombo = { key: "C", ctrl: true, shift: true };
    const event = makeKeyEvent("C", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("matches Shift+= (producing +) against = binding via shift-key equivalence", () => {
    const combo: KeyCombo = { key: "=", meta: true };
    const event = makeKeyEvent("+", { meta: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("matches Shift+- (producing _) against - binding via shift-key equivalence", () => {
    const combo: KeyCombo = { key: "-", ctrl: true };
    const event = makeKeyEvent("_", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("does not match shift-equivalent when other modifiers differ", () => {
    const combo: KeyCombo = { key: "=", meta: true };
    const event = makeKeyEvent("+", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  // #4979: a real Ctrl+Shift+` on a US layout reports key "~", so the default
  // New Terminal shortcut never fired from a real keyboard on Windows/Linux.
  it("matches a real Ctrl+Shift+` (producing ~) against the Shift+` binding", () => {
    const combo: KeyCombo = { key: "`", ctrl: true, shift: true };
    const event = makeKeyEvent("~", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("does not match the shifted character when the binding needs no Shift", () => {
    const combo: KeyCombo = { key: "`", ctrl: true };
    const event = makeKeyEvent("~", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  it("does not match the shifted character of another key", () => {
    const combo: KeyCombo = { key: "`", ctrl: true, shift: true };
    const event = makeKeyEvent("!", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });
});

describe("eventMatchesCombo — layout-independent physical-key matching", () => {
  // Letter/digit position shortcuts (Ctrl/Cmd+K, Cmd+0, …) must match the
  // physical key via event.code, so they fire on the same physical key on any
  // keyboard layout — even when the produced character (event.key) differs.

  it("matches Cmd+K on a non-US layout where physical K produces a different char", () => {
    const combo: KeyCombo = { key: "k", meta: true };
    // Physical K on some layouts yields e.g. "ĸ" — event.key would never equal "k".
    const event = makeCodeKeyEvent("KeyK", "ĸ", { meta: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("matches Ctrl+Shift+B when physical B yields a Cyrillic char (event.code wins)", () => {
    const combo: KeyCombo = { key: "B", ctrl: true, shift: true };
    const event = makeCodeKeyEvent("KeyB", "и", { ctrl: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("still matches on a US layout where event.code and event.key agree", () => {
    const combo: KeyCombo = { key: "k", meta: true };
    const event = makeCodeKeyEvent("KeyK", "k", { meta: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("matches by physical position, not character: KeyJ producing 'k' does NOT match combo k", () => {
    const combo: KeyCombo = { key: "k", meta: true };
    const event = makeCodeKeyEvent("KeyJ", "k", { meta: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  it("matches a digit shortcut by physical position (Cmd+0 on AZERTY where 0 yields 'à')", () => {
    const combo: KeyCombo = { key: "0", meta: true };
    const event = makeCodeKeyEvent("Digit0", "à", { meta: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("keeps modifier strictness under code matching (wrong modifier fails)", () => {
    const combo: KeyCombo = { key: "k", meta: true };
    const event = makeCodeKeyEvent("KeyK", "ĸ", { ctrl: true });
    expect(eventMatchesCombo(event, combo)).toBe(false);
  });

  it("leaves named keys (Arrow/Tab/Enter/F1) matched by event.key even when code is present", () => {
    const combo: KeyCombo = { key: "ArrowUp", alt: true, shift: true };
    const event = makeCodeKeyEvent("ArrowUp", "ArrowUp", { alt: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("leaves punctuation shortcuts matched by event.key (Ctrl+= with Equal code)", () => {
    const combo: KeyCombo = { key: "=", ctrl: true };
    const event = makeCodeKeyEvent("Equal", "=", { ctrl: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("keeps shift-key equivalence for punctuation (Shift+= producing + with Equal code)", () => {
    const combo: KeyCombo = { key: "=", meta: true };
    const event = makeCodeKeyEvent("Equal", "+", { meta: true, shift: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });

  it("falls back to event.key when no code is present (synthetic events keep matching)", () => {
    const combo: KeyCombo = { key: "b", ctrl: true };
    const event = makeKeyEvent("b", { ctrl: true });
    expect(eventMatchesCombo(event, combo)).toBe(true);
  });
});

describe("findMatchingAction — layout-independent (Linux/Win context)", () => {
  beforeEach(() => {
    clearOverrides();
  });

  it("finds toggle-sidebar for physical Ctrl+Shift+B even when it produces 'и' (Cyrillic)", () => {
    const event = makeCodeKeyEvent("KeyB", "и", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("toggle-sidebar");
  });

  it("finds close-tab for physical Ctrl+Shift+W even when it produces 'ц'", () => {
    const event = makeCodeKeyEvent("KeyW", "ц", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("close-tab");
  });

  it("finds reset-terminal-text for physical Ctrl+0 even when digit row yields a non-digit char", () => {
    const event = makeCodeKeyEvent("Digit0", "à", { ctrl: true });
    expect(findMatchingAction(event)).toBe("reset-terminal-text");
  });
});

describe("processKeyEvent — layout-independent chords (macOS context)", () => {
  let originalAgent: PropertyDescriptor | undefined;

  beforeEach(() => {
    clearOverrides();
    cancelChord();
    vi.useFakeTimers();
    originalAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });
  });

  afterEach(() => {
    cancelChord();
    vi.useRealTimers();
    if (originalAgent) {
      Object.defineProperty(navigator, "userAgent", originalAgent);
    } else {
      Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (jsdom)",
        configurable: true,
      });
    }
  });

  it("completes the Cmd+K Cmd+S chord by physical key on a non-US layout", () => {
    // Physical K then physical S, both producing non-Latin chars.
    expect(processKeyEvent(makeCodeKeyEvent("KeyK", "ĸ", { meta: true }))).toBe("chord-pending");
    expect(isChordPending()).toBe(true);
    expect(processKeyEvent(makeCodeKeyEvent("KeyS", "σ", { meta: true }))).toBe("show-shortcuts");
    expect(isChordPending()).toBe(false);
  });
});

describe("findMatchingAction (Linux/Win context)", () => {
  // jsdom user agent = Linux

  beforeEach(() => {
    clearOverrides();
  });

  it("finds toggle-sidebar for Ctrl+Shift+B (relocated to avoid tmux prefix)", () => {
    const event = makeKeyEvent("B", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("toggle-sidebar");
  });

  it("does not match toggle-sidebar for Ctrl+B (tmux prefix passes through, MT-KB-10)", () => {
    const event = makeKeyEvent("b", { ctrl: true });
    expect(findMatchingAction(event)).toBeNull();
  });

  it("finds toggle-broadcast for Alt+Shift+B (Ctrl+Shift+B is owned by toggle-sidebar)", () => {
    const event = makeKeyEvent("B", { alt: true, shift: true });
    expect(findMatchingAction(event)).toBe("toggle-broadcast");
  });

  it("toggle-broadcast ships bound and rebindable by default", () => {
    const combo = getEffectiveCombo("toggle-broadcast");
    expect(combo).not.toBeNull();
    expect(isUnboundCombo(combo!)).toBe(false);
    expect(getDefaultBindings().find((b) => b.action === "toggle-broadcast")?.configurable).toBe(
      true
    );
  });

  it("finds close-tab for Ctrl+Shift+W (relocated to avoid readline delete-word)", () => {
    const event = makeKeyEvent("W", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("close-tab");
  });

  it("does not match close-tab for Ctrl+W (readline delete-word passes through, MT-KB-09)", () => {
    const event = makeKeyEvent("w", { ctrl: true });
    expect(findMatchingAction(event)).toBeNull();
  });

  it("finds copy for Ctrl+Shift+C", () => {
    const event = makeKeyEvent("C", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("copy");
  });

  it("finds split-right for Alt+Shift+\\ (relocated off Ctrl+\\ SIGQUIT)", () => {
    const event = makeKeyEvent("\\", { alt: true, shift: true });
    expect(findMatchingAction(event)).toBe("split-right");
  });

  it("does not match split-right for Ctrl+\\ (SIGQUIT passes through, MT-KB-11)", () => {
    const event = makeKeyEvent("\\", { ctrl: true });
    expect(findMatchingAction(event)).toBeNull();
  });

  it("finds split-down for Alt+Shift+-", () => {
    const event = makeKeyEvent("-", { alt: true, shift: true });
    expect(findMatchingAction(event)).toBe("split-down");
  });

  it("finds paste for Ctrl+Shift+V", () => {
    const event = makeKeyEvent("V", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("paste");
  });

  it("finds increase-terminal-text for Ctrl+= (base key, #6754)", () => {
    const event = makeKeyEvent("=", { ctrl: true });
    expect(findMatchingAction(event)).toBe("increase-terminal-text");
  });

  it("finds zoom-in (interface size) for Ctrl+Shift+= producing + (#6754)", () => {
    const event = makeKeyEvent("+", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("zoom-in");
  });

  it("finds show-shortcuts for Ctrl+F1 (relocated off Ctrl+K Ctrl+S chord)", () => {
    const event = makeKeyEvent("F1", { ctrl: true });
    expect(findMatchingAction(event)).toBe("show-shortcuts");
  });

  it("finds the terminal-yielding overlay action for bare F1 (#5194)", () => {
    expect(findMatchingAction(makeKeyEvent("F1"))).toBe("show-shortcuts-outside-terminal");
    expect(getActionScope("show-shortcuts-outside-terminal")).toBe("yields-to-terminal");
    expect(getActionScope("show-shortcuts")).toBe("global");
    expect(checkConflict({ key: "F1" }, "show-shortcuts-outside-terminal")).toBeNull();
    expect(checkConflict({ key: "F1", ctrl: true }, "show-shortcuts")).toBeNull();
  });

  it("finds focus-up for Alt+Shift+ArrowUp (relocated off Ctrl+Alt+Arrow)", () => {
    const event = makeKeyEvent("ArrowUp", { alt: true, shift: true });
    expect(findMatchingAction(event)).toBe("focus-up");
  });

  it("does not match focus-up for Ctrl+Alt+ArrowUp (workspace switch passes through)", () => {
    const event = makeKeyEvent("ArrowUp", { ctrl: true, alt: true });
    expect(findMatchingAction(event)).toBeNull();
  });

  it("finds close-tab-group for Ctrl+Shift+F4 (#5316)", () => {
    const event = makeKeyEvent("F4", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBe("close-tab-group");
  });

  it("leaves Ctrl+Shift+Q (the usual Linux quit chord) unbound (#5316)", () => {
    const event = makeKeyEvent("Q", { ctrl: true, shift: true });
    expect(findMatchingAction(event)).toBeNull();
  });

  it("keeps a user override of close-tab-group on the old Ctrl+Shift+Q (#5316)", () => {
    setOverrides([{ action: "close-tab-group", key: "Ctrl+Shift+Q" }]);
    expect(findMatchingAction(makeKeyEvent("Q", { ctrl: true, shift: true }))).toBe(
      "close-tab-group"
    );
    expect(findMatchingAction(makeKeyEvent("F4", { ctrl: true, shift: true }))).toBeNull();
    clearOverrides();
  });

  it("returns null for unrecognized keys", () => {
    const event = makeKeyEvent("z", { ctrl: true });
    expect(findMatchingAction(event)).toBeNull();
  });
});

describe("isAppShortcut", () => {
  it("returns true for known shortcuts", () => {
    expect(isAppShortcut(makeKeyEvent("B", { ctrl: true, shift: true }))).toBe(true);
  });

  it("returns false for unknown keys", () => {
    expect(isAppShortcut(makeKeyEvent("z"))).toBe(false);
  });
});

describe("overrides", () => {
  beforeEach(() => {
    clearOverrides();
  });

  it("setOverrides replaces bindings", () => {
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Shift+b" }]);
    const combo = getEffectiveCombo("toggle-sidebar");
    expect(combo).toBeDefined();
    expect((combo as KeyCombo).shift).toBe(true);
  });

  it("setOverride for a single action", () => {
    setOverride("close-tab", { key: "q", ctrl: true });
    const combo = getEffectiveCombo("close-tab") as KeyCombo;
    expect(combo.key).toBe("q");
    expect(combo.ctrl).toBe(true);
  });

  it("setOverride with null removes override", () => {
    setOverride("close-tab", { key: "q", ctrl: true });
    setOverride("close-tab", null);
    const combo = getEffectiveCombo("close-tab") as KeyCombo;
    // Should be back to default (Ctrl+Shift+W on Linux)
    expect(combo.key).toBe("W");
    expect(combo.ctrl).toBe(true);
    expect(combo.shift).toBe(true);
  });

  it("clearOverrides resets all", () => {
    // Override to a binding distinct from the new default (which is Ctrl+Shift+B).
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Alt+b" }]);
    const overridden = getEffectiveCombo("toggle-sidebar") as KeyCombo;
    expect(overridden.alt).toBe(true);

    clearOverrides();
    const restored = getEffectiveCombo("toggle-sidebar") as KeyCombo;
    expect(restored.alt).toBeUndefined();
    expect(restored.ctrl).toBe(true);
    expect(restored.shift).toBe(true);
    expect(restored.key).toBe("B");
  });
});

describe("unbind", () => {
  beforeEach(() => {
    clearOverrides();
  });

  it("isUnboundCombo recognizes empty combos and null", () => {
    expect(isUnboundCombo(UNBOUND_COMBO)).toBe(true);
    expect(isUnboundCombo({ key: "" })).toBe(true);
    expect(isUnboundCombo([])).toBe(true);
    expect(isUnboundCombo(null)).toBe(false);
    expect(isUnboundCombo({ key: "W", ctrl: true })).toBe(false);
  });

  it("unbindAction clears the binding so the action no longer fires on its former keys", () => {
    // close-tab defaults to Ctrl+Shift+W on Linux/Win.
    expect(findMatchingAction(makeKeyEvent("W", { ctrl: true, shift: true }))).toBe("close-tab");

    unbindAction("close-tab");

    expect(isUnboundCombo(getEffectiveCombo("close-tab"))).toBe(true);
    expect(findMatchingAction(makeKeyEvent("W", { ctrl: true, shift: true }))).toBeNull();
    expect(processKeyEvent(makeKeyEvent("W", { ctrl: true, shift: true }))).toBeNull();
  });

  it("an unbound action does NOT fall back to its platform default", () => {
    unbindAction("toggle-sidebar");
    const combo = getEffectiveCombo("toggle-sidebar");
    expect(isUnboundCombo(combo)).toBe(true);
    // Would be Ctrl+Shift+B if it had fallen back to the default.
    expect(findMatchingAction(makeKeyEvent("B", { ctrl: true, shift: true }))).toBeNull();
  });

  it("unbound state persists through serialization round-trip", () => {
    unbindAction("copy");
    const entries = getOverrides();
    const copyEntry = entries.find((e) => e.action === "copy");
    expect(copyEntry).toBeDefined();
    expect(copyEntry?.key).toBe("");

    // Simulate reload from persisted settings.
    clearOverrides();
    expect(isUnboundCombo(getEffectiveCombo("copy"))).toBe(false);
    setOverrides(entries);
    expect(isUnboundCombo(getEffectiveCombo("copy"))).toBe(true);
    expect(findMatchingAction(makeKeyEvent("C", { ctrl: true, shift: true }))).toBeNull();
  });

  it("reset-to-default restores an unbound action", () => {
    unbindAction("close-tab");
    expect(isUnboundCombo(getEffectiveCombo("close-tab"))).toBe(true);

    setOverride("close-tab", null);
    expect(isUnboundCombo(getEffectiveCombo("close-tab"))).toBe(false);
    expect(findMatchingAction(makeKeyEvent("W", { ctrl: true, shift: true }))).toBe("close-tab");
  });

  it("an unbound action is not reported as a conflict for a new binding", () => {
    unbindAction("close-tab");
    // Binding another action to close-tab's former keys must not conflict.
    expect(checkConflict({ key: "W", ctrl: true, shift: true }, "toggle-sidebar")).toBeNull();
  });
});

describe("checkConflict", () => {
  beforeEach(() => {
    clearOverrides();
  });

  it("detects conflict with existing binding", () => {
    // Ctrl+Shift+W is used by close-tab
    const conflict = checkConflict({ key: "W", ctrl: true, shift: true }, "toggle-sidebar");
    expect(conflict).toBe("close-tab");
  });

  it("excludes the specified action from conflict check", () => {
    const conflict = checkConflict({ key: "W", ctrl: true, shift: true }, "close-tab");
    expect(conflict).toBeNull();
  });

  it("returns null when no conflict", () => {
    const conflict = checkConflict({ key: "z", ctrl: true, shift: true });
    expect(conflict).toBeNull();
  });

  it("detects a chord candidate colliding with an existing chord binding", () => {
    // Bind "new-terminal" to the Ctrl+K Ctrl+S chord, then a fresh candidate for
    // the same chord must report the collision.
    setOverride("new-terminal", [
      { key: "k", ctrl: true },
      { key: "s", ctrl: true },
    ]);
    const conflict = checkConflict(
      [
        { key: "k", ctrl: true },
        { key: "s", ctrl: true },
      ],
      "toggle-sidebar"
    );
    expect(conflict).toBe("new-terminal");
  });

  it("does not flag two chords that share a leader but differ in the second combo", () => {
    setOverride("new-terminal", [
      { key: "k", ctrl: true },
      { key: "s", ctrl: true },
    ]);
    const conflict = checkConflict(
      [
        { key: "k", ctrl: true },
        { key: "j", ctrl: true },
      ],
      "toggle-sidebar"
    );
    expect(conflict).toBeNull();
  });
});

describe("recorded chord round-trips through the engine matcher", () => {
  let originalAgent: PropertyDescriptor | undefined;

  beforeEach(() => {
    clearOverrides();
    cancelChord();
    vi.useFakeTimers();
    originalAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });
  });

  afterEach(() => {
    clearOverrides();
    cancelChord();
    vi.useRealTimers();
    if (originalAgent) {
      Object.defineProperty(navigator, "userAgent", originalAgent);
    } else {
      Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (jsdom)",
        configurable: true,
      });
    }
  });

  it("fires the action for a user-recorded two-combo chord", () => {
    // This is exactly the shape the settings recorder persists for a chord: an
    // override whose combo is a KeyCombo[] of length 2.
    setOverride("new-terminal", [
      { key: "k", meta: true },
      { key: "j", meta: true },
    ]);

    // First combo arms chord mode…
    expect(processKeyEvent(makeKeyEvent("k", { meta: true }))).toBe("chord-pending");
    expect(isChordPending()).toBe(true);

    // …second combo completes it and fires the recorded action.
    expect(processKeyEvent(makeKeyEvent("j", { meta: true }))).toBe("new-terminal");
    expect(isChordPending()).toBe(false);
  });
});

describe("getDefaultBindings", () => {
  it("returns all default bindings", () => {
    const bindings = getDefaultBindings();
    expect(bindings.length).toBe(DEFAULT_BINDINGS.length);
    expect(bindings.length).toBeGreaterThan(10);
  });

  it("every binding has required fields", () => {
    for (const b of getDefaultBindings()) {
      expect(b.action).toBeTruthy();
      expect(b.label).toBeTruthy();
      expect(b.category).toBeTruthy();
      expect(b.macDefault).toBeDefined();
      expect(b.winLinuxDefault).toBeDefined();
    }
  });

  it("has directional focus bindings", () => {
    const actions = DEFAULT_BINDINGS.map((b) => b.action);
    expect(actions).toContain("focus-up");
    expect(actions).toContain("focus-down");
    expect(actions).toContain("focus-left");
    expect(actions).toContain("focus-right");
  });

  it("has split-right and split-down bindings", () => {
    const actions = DEFAULT_BINDINGS.map((b) => b.action);
    expect(actions).toContain("split-right");
    expect(actions).toContain("split-down");
  });

  it("split-down is distinct from split-right on every platform", () => {
    const binding = DEFAULT_BINDINGS.find((b) => b.action === "split-down");
    expect(binding).toBeDefined();
    const macCombo = binding!.macDefault as KeyCombo;
    expect(macCombo.meta).toBe(true);
    expect(macCombo.shift).toBe(true);
    expect(macCombo.key).toBe("\\");
    // Win/Linux: Alt+Shift+- avoids the SIGQUIT-firing Ctrl+\ family entirely.
    const winCombo = binding!.winLinuxDefault as KeyCombo;
    expect(winCombo.ctrl).toBeFalsy();
    expect(winCombo.alt).toBe(true);
    expect(winCombo.shift).toBe(true);
    expect(winCombo.key).toBe("-");
  });

  it("does not bind any Win/Linux default to a shell-reserved combo", () => {
    // Defaults must not collide with readline / tmux / vim / SSH-to-remote keys.
    // (Custom user overrides are protected separately by pass-through.)
    for (const binding of DEFAULT_BINDINGS) {
      const combo = binding.winLinuxDefault;
      // Actions that ship unbound (null default) cannot collide with anything.
      if (!combo) continue;
      // `file-browser` actions never fire through the global engine: only a
      // focused file browser / transfer pane matches them, never a terminal
      // (Ctrl+L edits the path there, #5540, and still clears a shell).
      if (binding.scope === "file-browser") continue;
      // Nor do `editor` actions: a focused file editor matches them (#8666),
      // so a terminal keeps Ctrl+S, Ctrl+F, Ctrl+H and Ctrl+G.
      if (binding.scope === "editor") continue;
      const single = Array.isArray(combo) ? combo[0] : combo;
      // Simulate the modifier state that a key event would carry for this combo.
      const fakeEvent = {
        key: single.key,
        ctrlKey: !!single.ctrl,
        shiftKey: !!single.shift,
        altKey: !!single.alt,
        metaKey: !!single.meta,
      } as KeyboardEvent;
      expect(
        isShellReservedKey(fakeEvent),
        `${binding.action} default ${serializeBinding(combo)} collides with a shell-reserved key`
      ).toBe(false);
    }
  });

  it("does not have focus-next-panel or focus-prev-panel", () => {
    const actions = DEFAULT_BINDINGS.map((b) => b.action);
    expect(actions).not.toContain("focus-next-panel");
    expect(actions).not.toContain("focus-prev-panel");
  });

  it("declares the OSC 133 command-mark actions as terminal-scoped (#3415)", () => {
    const byAction = new Map(DEFAULT_BINDINGS.map((b) => [b.action, b]));
    const prev = byAction.get("jump-prev-prompt")!;
    const next = byAction.get("jump-next-prompt")!;
    expect(prev.macDefault).toEqual({ key: "ArrowUp", meta: true });
    expect(prev.winLinuxDefault).toEqual({ key: "ArrowUp", ctrl: true, shift: true });
    expect(next.macDefault).toEqual({ key: "ArrowDown", meta: true });
    expect(next.winLinuxDefault).toEqual({ key: "ArrowDown", ctrl: true, shift: true });
    for (const action of [
      "jump-prev-prompt",
      "jump-next-prompt",
      "select-last-command-output",
      "copy-last-command-output",
    ]) {
      const binding = byAction.get(action);
      expect(binding, action).toBeDefined();
      expect(binding!.scope).toBe("terminal");
      expect(binding!.category).toBe("terminal");
      expect(binding!.configurable).toBe(true);
    }
    // Output selection/copy ship unbound; users can bind them in Settings.
    expect(byAction.get("select-last-command-output")!.macDefault).toBeNull();
    expect(byAction.get("copy-last-command-output")!.winLinuxDefault).toBeNull();
  });

  it("binds Find next / previous in terminal to Cmd+G / Cmd+Shift+G on macOS only (#9864)", () => {
    const byAction = new Map(DEFAULT_BINDINGS.map((b) => [b.action, b]));
    const next = byAction.get("find-next-in-terminal");
    const previous = byAction.get("find-previous-in-terminal");
    expect(next?.label).toBe("Find next in terminal");
    expect(previous?.label).toBe("Find previous in terminal");
    expect(next!.macDefault).toEqual({ key: "g", meta: true });
    expect(previous!.macDefault).toEqual({ key: "G", meta: true, shift: true });
    // Windows/Linux keys belong to the terminal's programs: no default there.
    expect(next!.winLinuxDefault).toBeNull();
    expect(previous!.winLinuxDefault).toBeNull();
    for (const binding of [next!, previous!]) {
      expect(binding.scope).toBe("terminal");
      expect(binding.category).toBe("terminal");
      expect(binding.configurable).toBe(true);
    }
  });

  it("Find next / previous in terminal defaults collide with no other macOS default (#9864)", () => {
    for (const action of ["find-next-in-terminal", "find-previous-in-terminal"]) {
      const binding = DEFAULT_BINDINGS.find((b) => b.action === action)!;
      const combo = binding.macDefault as KeyCombo;
      const clash = DEFAULT_BINDINGS.filter((other) => other.action !== action).find(
        (other) =>
          other.macDefault &&
          !Array.isArray(other.macDefault) &&
          serializeCombo(other.macDefault) === serializeCombo(combo)
      );
      expect(clash?.action, `${action} ${serializeCombo(combo)}`).toBeUndefined();
    }
  });

  it("prompt-jump defaults collide with no other default binding", () => {
    for (const action of ["jump-prev-prompt", "jump-next-prompt"]) {
      const binding = DEFAULT_BINDINGS.find((b) => b.action === action)!;
      for (const platformCombo of [binding.macDefault, binding.winLinuxDefault]) {
        const combo = platformCombo as KeyCombo;
        const clash = DEFAULT_BINDINGS.filter((other) => other.action !== action).find((other) =>
          [other.macDefault, other.winLinuxDefault].some(
            (c) => c && !Array.isArray(c) && serializeCombo(c) === serializeCombo(combo)
          )
        );
        expect(clash?.action, `${action} ${serializeCombo(combo)}`).toBeUndefined();
      }
    }
  });

  it("clear-terminal macOS binding uses Shift to avoid chord conflict", () => {
    const binding = DEFAULT_BINDINGS.find((b) => b.action === "clear-terminal");
    expect(binding).toBeDefined();
    const macCombo = binding!.macDefault as KeyCombo;
    expect(macCombo.shift).toBe(true);
    expect(macCombo.meta).toBe(true);
  });
});

describe("getEffectiveCombo (macOS context)", () => {
  let originalAgent: PropertyDescriptor | undefined;

  beforeEach(() => {
    clearOverrides();
    originalAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });
  });

  afterEach(() => {
    if (originalAgent) {
      Object.defineProperty(navigator, "userAgent", originalAgent);
    } else {
      Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (jsdom)",
        configurable: true,
      });
    }
  });

  it("returns macDefault on macOS", () => {
    const combo = getEffectiveCombo("toggle-sidebar") as KeyCombo;
    expect(combo.meta).toBe(true);
    expect(combo.ctrl).toBeUndefined();
  });

  it("returns null for unknown action", () => {
    expect(getEffectiveCombo("nonexistent")).toBeNull();
  });
});

describe("processKeyEvent (chord support, macOS context)", () => {
  // The Cmd+K Cmd+S chord for "Keyboard Shortcuts" is retained on macOS where
  // Cmd does not collide with shell readline. Win/Linux uses a non-chord Ctrl+F1.
  let originalAgent: PropertyDescriptor | undefined;

  beforeEach(() => {
    clearOverrides();
    cancelChord();
    vi.useFakeTimers();
    originalAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });
  });

  afterEach(() => {
    cancelChord();
    vi.useRealTimers();
    if (originalAgent) {
      Object.defineProperty(navigator, "userAgent", originalAgent);
    } else {
      Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (jsdom)",
        configurable: true,
      });
    }
  });

  it("returns single-combo action for non-chord bindings", () => {
    const event = makeKeyEvent("b", { meta: true });
    expect(processKeyEvent(event)).toBe("toggle-sidebar");
  });

  it("returns chord-pending on first key of a chord", () => {
    const event = makeKeyEvent("k", { meta: true });
    expect(processKeyEvent(event)).toBe("chord-pending");
    expect(isChordPending()).toBe(true);
  });

  it("completes chord on second key", () => {
    const first = makeKeyEvent("k", { meta: true });
    processKeyEvent(first);

    const second = makeKeyEvent("s", { meta: true });
    expect(processKeyEvent(second)).toBe("show-shortcuts");
    expect(isChordPending()).toBe(false);
  });

  it("cancels chord on wrong second key", () => {
    const first = makeKeyEvent("k", { meta: true });
    processKeyEvent(first);

    // Wrong second key — should cancel chord and try single-combo match
    const second = makeKeyEvent("b", { meta: true });
    const result = processKeyEvent(second);
    expect(result).toBe("toggle-sidebar"); // Falls through to single-combo match
    expect(isChordPending()).toBe(false);
  });

  it("cancels chord after timeout", () => {
    const first = makeKeyEvent("k", { meta: true });
    processKeyEvent(first);
    expect(isChordPending()).toBe(true);

    vi.advanceTimersByTime(1500);
    expect(isChordPending()).toBe(false);
  });

  it("cancelChord clears pending state", () => {
    const first = makeKeyEvent("k", { meta: true });
    processKeyEvent(first);
    expect(isChordPending()).toBe(true);

    cancelChord();
    expect(isChordPending()).toBe(false);
  });
});

describe("isShellReservedKey", () => {
  it("matches Ctrl+letter combinations (readline/emacs/tmux range)", () => {
    for (const letter of ["a", "b", "c", "k", "l", "w", "z"]) {
      expect(isShellReservedKey(makeKeyEvent(letter, { ctrl: true }))).toBe(true);
    }
  });

  it("matches Ctrl+\\ (SIGQUIT), Ctrl+[ (Esc), Ctrl+] (telnet escape)", () => {
    expect(isShellReservedKey(makeKeyEvent("\\", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeKeyEvent("[", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeKeyEvent("]", { ctrl: true }))).toBe(true);
  });

  it("matches Alt+letter combinations (readline word-motion)", () => {
    expect(isShellReservedKey(makeKeyEvent("b", { alt: true }))).toBe(true);
    expect(isShellReservedKey(makeKeyEvent("f", { alt: true }))).toBe(true);
  });

  it("does not match Ctrl+Shift+letter (those are app/terminal-emulator shortcuts)", () => {
    expect(isShellReservedKey(makeKeyEvent("W", { ctrl: true, shift: true }))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("C", { ctrl: true, shift: true }))).toBe(false);
  });

  it("does not match Alt+Shift+letter or Alt+Shift+key", () => {
    expect(isShellReservedKey(makeKeyEvent("\\", { alt: true, shift: true }))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("-", { alt: true, shift: true }))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("ArrowUp", { alt: true, shift: true }))).toBe(false);
  });

  it("does not match Cmd-based combos (macOS shortcuts never collide with shell)", () => {
    expect(isShellReservedKey(makeKeyEvent("w", { meta: true }))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("b", { meta: true }))).toBe(false);
  });

  it("does not match plain letters or function keys", () => {
    expect(isShellReservedKey(makeKeyEvent("a"))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("F1"))).toBe(false);
  });

  it("does not match Ctrl+Alt (modifier doubled, used by app focus shortcuts elsewhere)", () => {
    expect(isShellReservedKey(makeKeyEvent("ArrowUp", { ctrl: true, alt: true }))).toBe(false);
  });

  it("matches Ctrl+<physical letter> on a non-US layout (event.code, not event.key)", () => {
    // Cyrillic layout: the physical "A"/"C" keys emit "ф"/"с", not "a"/"c",
    // but the terminal control chars are tied to physical key position, so
    // Ctrl+A / Ctrl+C must still pass through to the terminal.
    expect(isShellReservedKey(makeCodeKeyEvent("KeyA", "ф", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeCodeKeyEvent("KeyC", "с", { ctrl: true }))).toBe(true);
  });

  it("matches Ctrl+letter on a US layout when event.code is present", () => {
    expect(isShellReservedKey(makeCodeKeyEvent("KeyC", "c", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeCodeKeyEvent("KeyZ", "z", { ctrl: true }))).toBe(true);
  });

  it("matches Alt+<physical letter> on a non-US layout (readline word-motion)", () => {
    // Cyrillic layout: physical "B" key emits "и".
    expect(isShellReservedKey(makeCodeKeyEvent("KeyB", "и", { alt: true }))).toBe(true);
  });

  it("matches Ctrl+\\ / Ctrl+[ / Ctrl+] by physical key on a non-US layout", () => {
    // The physical Backslash/BracketLeft/BracketRight keys stay reserved even
    // when the layout maps them to different characters.
    expect(isShellReservedKey(makeCodeKeyEvent("Backslash", "\\", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeCodeKeyEvent("BracketLeft", "ш", { ctrl: true }))).toBe(true);
    expect(isShellReservedKey(makeCodeKeyEvent("BracketRight", "щ", { ctrl: true }))).toBe(true);
  });

  it("does not match non-letter physical keys under Ctrl (digits, other punctuation)", () => {
    expect(isShellReservedKey(makeCodeKeyEvent("Digit1", "1", { ctrl: true }))).toBe(false);
    expect(isShellReservedKey(makeCodeKeyEvent("Minus", "-", { ctrl: true }))).toBe(false);
  });

  it("does not match Cmd/Shift combos even when event.code is a letter key", () => {
    expect(isShellReservedKey(makeCodeKeyEvent("KeyW", "ц", { meta: true }))).toBe(false);
    expect(isShellReservedKey(makeCodeKeyEvent("KeyC", "С", { ctrl: true, shift: true }))).toBe(
      false
    );
  });

  it("does not match a plain physical letter (no modifiers) on a non-US layout", () => {
    expect(isShellReservedKey(makeCodeKeyEvent("KeyA", "ф"))).toBe(false);
  });
});

describe("isEventFromTerminal", () => {
  it("returns true when the event target is inside an .xterm element", () => {
    const xtermRoot = document.createElement("div");
    xtermRoot.className = "xterm";
    const inner = document.createElement("textarea");
    xtermRoot.appendChild(inner);
    document.body.appendChild(xtermRoot);

    const event = new KeyboardEvent("keydown", { key: "w" });
    Object.defineProperty(event, "target", { value: inner, configurable: true });
    expect(isEventFromTerminal(event)).toBe(true);

    document.body.removeChild(xtermRoot);
  });

  it("returns false when the event target is outside any .xterm element", () => {
    const outside = document.createElement("input");
    document.body.appendChild(outside);

    const event = new KeyboardEvent("keydown", { key: "w" });
    Object.defineProperty(event, "target", { value: outside, configurable: true });
    expect(isEventFromTerminal(event)).toBe(false);

    document.body.removeChild(outside);
  });
});

describe("bare function keys yield to terminal programs (#5194)", () => {
  // Maintainer decision (F6, 2026-10-15): terminal programs keep plain
  // function keys; a shortcut needs a modifier variant inside terminals.
  const isFunctionKey = (key: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  const combos = (c: KeyCombo | KeyCombo[] | null | undefined): KeyCombo[] =>
    c == null ? [] : Array.isArray(c) ? c : [c];

  it("scopes every default bound to an unmodified (or Shift-only) F-key as yields-to-terminal", () => {
    const offenders = DEFAULT_BINDINGS.filter((b) =>
      [b.macDefault, b.winLinuxDefault, ...(b.macAlternates ?? []), ...(b.winLinuxAlternates ?? [])]
        .flatMap(combos)
        .some((c) => isFunctionKey(c.key) && !c.ctrl && !c.alt && !c.meta)
    )
      .filter((b) => b.scope !== "yields-to-terminal")
      .map((b) => b.action);
    expect(offenders).toEqual([]);
  });
});

describe("landmark focus cycling (F6 / Shift+F6, #4773)", () => {
  beforeEach(() => {
    clearOverrides();
  });

  it("binds F6 to focus-next-region and Shift+F6 to focus-prev-region", () => {
    expect(findMatchingAction(makeKeyEvent("F6"))).toBe("focus-next-region");
    expect(findMatchingAction(makeKeyEvent("F6", { shift: true }))).toBe("focus-prev-region");
  });

  it("binds Ctrl+F6 / Ctrl+Shift+F6 to the terminal-capable variants", () => {
    expect(findMatchingAction(makeKeyEvent("F6", { ctrl: true }))).toBe(
      "focus-next-region-anywhere"
    );
    expect(findMatchingAction(makeKeyEvent("F6", { ctrl: true, shift: true }))).toBe(
      "focus-prev-region-anywhere"
    );
  });

  it("ships the same bare F6 defaults on macOS and Win/Linux", () => {
    for (const action of ["focus-next-region", "focus-prev-region"]) {
      const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
      expect(binding?.configurable).toBe(true);
      expect(binding?.category).toBe("navigation");
      expect(binding?.macDefault).toEqual(binding?.winLinuxDefault);
    }
  });

  it("uses Cmd rather than Ctrl for the terminal-capable variants on macOS", () => {
    // Ctrl+F6 is macOS's own "move focus to the floating window" key.
    const next = DEFAULT_BINDINGS.find((b) => b.action === "focus-next-region-anywhere");
    const prev = DEFAULT_BINDINGS.find((b) => b.action === "focus-prev-region-anywhere");
    expect(next?.macDefault).toEqual({ key: "F6", meta: true });
    expect(prev?.macDefault).toEqual({ key: "F6", meta: true, shift: true });
    expect(next?.configurable && prev?.configurable).toBe(true);
  });

  it("yields bare F6 / Shift+F6 to a focused terminal, but not the Ctrl variants", () => {
    expect(getActionScope("focus-next-region")).toBe("yields-to-terminal");
    expect(getActionScope("focus-prev-region")).toBe("yields-to-terminal");
    expect(getActionScope("focus-next-region-anywhere")).toBe("global");
    expect(getActionScope("focus-prev-region-anywhere")).toBe("global");
  });

  it("does not collide with any other default binding", () => {
    expect(checkConflict({ key: "F6" }, "focus-next-region")).toBeNull();
    expect(checkConflict({ key: "F6", shift: true }, "focus-prev-region")).toBeNull();
    expect(checkConflict({ key: "F6", ctrl: true }, "focus-next-region-anywhere")).toBeNull();
    expect(
      checkConflict({ key: "F6", ctrl: true, shift: true }, "focus-prev-region-anywhere")
    ).toBeNull();
  });

  it("is not shell-reserved", () => {
    expect(isShellReservedKey(makeKeyEvent("F6"))).toBe(false);
    expect(isShellReservedKey(makeKeyEvent("F6", { ctrl: true }))).toBe(false);
    expect(isAppShortcut(makeKeyEvent("F6", { ctrl: true }))).toBe(true);
  });

  it("is rebindable, and the old key is released", () => {
    setOverride("focus-next-region", { key: "F7" });
    expect(findMatchingAction(makeKeyEvent("F7"))).toBe("focus-next-region");
    expect(findMatchingAction(makeKeyEvent("F6"))).toBeNull();
  });

  it("can be unbound so F6 reaches the terminal", () => {
    unbindAction("focus-next-region");
    expect(isAppShortcut(makeKeyEvent("F6"))).toBe(false);
  });
});

describe("default bindings never collide (#5316)", () => {
  type Platform = "mac" | "winLinux";

  /** Every default binding of an action on one platform: primary + alternates. */
  function platformBindings(binding: KeyBinding, platform: Platform): KeyCombo[][] {
    const primary = platform === "mac" ? binding.macDefault : binding.winLinuxDefault;
    const alternates =
      (platform === "mac" ? binding.macAlternates : binding.winLinuxAlternates) ?? [];
    return [primary, ...alternates]
      .filter((c): c is KeyCombo | KeyCombo[] => !!c)
      .map((c) => (Array.isArray(c) ? c : [c]));
  }

  /** Same rule as checkConflict: chords clash on the full sequence, else on the leader. */
  function clash(a: KeyCombo[], b: KeyCombo[]): boolean {
    const same = (x: KeyCombo, y: KeyCombo) => serializeCombo(x) === serializeCombo(y);
    if (a.length >= 2 && b.length >= 2) return same(a[0], b[0]) && same(a[1], b[1]);
    return same(a[0], b[0]);
  }

  for (const platform of ["mac", "winLinux"] as const) {
    it(`has no two ${platform} defaults on the same chord`, () => {
      const clashes: string[] = [];
      DEFAULT_BINDINGS.forEach((a, i) => {
        DEFAULT_BINDINGS.slice(i + 1).forEach((b) => {
          // Surfaces that never see each other's keys may share one (#8666).
          if (scopesAreDisjoint(a.scope ?? "global", b.scope ?? "global")) return;
          for (const ca of platformBindings(a, platform)) {
            for (const cb of platformBindings(b, platform)) {
              if (clash(ca, cb)) {
                clashes.push(`${a.action} / ${b.action}: ${serializeBinding(ca)}`);
              }
            }
          }
        });
      });
      expect(clashes).toEqual([]);
    });
  }

  it("binds no Win/Linux default to a desktop quit / close-window chord", () => {
    // Ctrl+Shift+Q and Ctrl+Q quit many Linux apps; Alt+F4 closes the window.
    const reserved = ["Ctrl+Shift+Q", "Ctrl+Q", "Alt+F4"];
    for (const binding of DEFAULT_BINDINGS) {
      for (const seq of platformBindings(binding, "winLinux")) {
        expect(reserved, binding.action).not.toContain(serializeCombo(seq[0]));
      }
    }
  });

  it("binds no macOS default to Cmd+Q (Quit) or Cmd+H / Cmd+M (Hide / Minimize)", () => {
    const reserved = ["Cmd+q", "Cmd+h", "Cmd+m"].map((s) => s.toLowerCase());
    for (const binding of DEFAULT_BINDINGS) {
      for (const seq of platformBindings(binding, "mac")) {
        expect(reserved, binding.action).not.toContain(serializeCombo(seq[0]).toLowerCase());
      }
    }
  });

  it("binds Close panel beside Close tab / Close tab group, off the shell keys (#5779)", () => {
    const panel = DEFAULT_BINDINGS.find((b) => b.action === "close-panel")!;
    expect(panel.macDefault).toEqual({ key: "w", meta: true, alt: true });
    // Alt+Shift+W, like Split right / down: Ctrl+W and Alt+W stay with the shell.
    expect(panel.winLinuxDefault).toEqual({ key: "W", alt: true, shift: true });
    expect(panel.configurable).toBe(true);
  });

  it("ships toggle-session-logging and play-macro unbound but bindable (#5779)", () => {
    for (const action of ["toggle-session-logging", "play-macro"]) {
      const binding = DEFAULT_BINDINGS.find((b) => b.action === action);
      expect(binding, action).toBeDefined();
      expect(binding!.macDefault).toBeNull();
      expect(binding!.winLinuxDefault).toBeNull();
      expect(binding!.configurable).toBe(true);
    }
  });

  it("moves Close Tab Group to Ctrl+Shift+F4 and keeps Cmd+Shift+W on macOS", () => {
    const group = DEFAULT_BINDINGS.find((b) => b.action === "close-tab-group")!;
    expect(group.winLinuxDefault).toEqual({ key: "F4", ctrl: true, shift: true });
    expect(group.macDefault).toEqual({ key: "w", meta: true, shift: true });
  });
});
