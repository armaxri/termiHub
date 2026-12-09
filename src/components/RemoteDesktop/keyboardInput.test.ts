import { describe, expect, it } from "vitest";
import {
  characterKeysym,
  KeyTranslator,
  modifierProducedCharacter,
  type KeyEventLike,
} from "./keyboardInput";

/** A German-layout key event fixture: `code` is the US position, `key` the glyph. */
function ev(code: string, key: string, mods: Partial<KeyEventLike> & { altGr?: boolean } = {}) {
  const { altGr, ...rest } = mods;
  return {
    code,
    key,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    getModifierState: (m: string) => m === "AltGraph" && altGr === true,
    ...rest,
  } satisfies KeyEventLike;
}

/** Type one key (down + up) and return everything sent. */
function tap(keys: KeyTranslator, e: KeyEventLike) {
  return [...keys.keyDown(e), ...keys.keyUp(e)];
}

describe("characterKeysym", () => {
  it("maps Latin-1 characters to themselves", () => {
    expect(characterKeysym("a")).toBe(0x61);
    expect(characterKeysym("@")).toBe(0x40);
    expect(characterKeysym("ö")).toBe(0xf6);
    expect(characterKeysym("ß")).toBe(0xdf);
    expect(characterKeysym(" ")).toBe(0x20);
  });

  it("maps other characters to Unicode keysyms", () => {
    expect(characterKeysym("€")).toBe(0x010020ac);
    expect(characterKeysym("😀")).toBe(0x0101f600);
  });

  it("is undefined for named, dead and control keys", () => {
    for (const key of ["Enter", "Shift", "Dead", "", "\u0007", "\u007f"]) {
      expect(characterKeysym(key)).toBeUndefined();
    }
  });
});

describe("KeyTranslator on a German layout (#6929)", () => {
  it("types the layout's character, not the US one, for z/y and umlauts", () => {
    const keys = new KeyTranslator();
    expect(tap(keys, ev("KeyY", "z"))).toEqual([
      { kind: "key", code: "KeyY", pressed: true, keysym: 0x7a },
      { kind: "key", code: "KeyY", pressed: false, keysym: 0x7a },
    ]);
    expect(keys.keyDown(ev("KeyZ", "y"))[0]).toMatchObject({ keysym: 0x79 });
    expect(keys.keyDown(ev("Semicolon", "ö"))[0]).toMatchObject({ keysym: 0xf6 });
    expect(keys.keyDown(ev("Quote", "ä"))[0]).toMatchObject({ keysym: 0xe4 });
    expect(keys.keyDown(ev("BracketLeft", "ü"))[0]).toMatchObject({ keysym: 0xfc });
    expect(keys.keyDown(ev("Minus", "ß"))[0]).toMatchObject({ keysym: 0xdf });
  });

  it("sends AltGr+Q as @ without the AltGr modifier (Windows: Ctrl+Alt)", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("ControlLeft", "Control", { ctrlKey: true }));
    keys.keyDown(ev("AltRight", "AltGraph", { ctrlKey: true, altKey: true, altGr: true }));
    const sent = keys.keyDown(ev("KeyQ", "@", { ctrlKey: true, altKey: true, altGr: true }));
    expect(sent).toEqual([
      { kind: "key", code: "ControlLeft", pressed: false },
      { kind: "key", code: "AltRight", pressed: false },
      { kind: "key", code: "KeyQ", pressed: true, keysym: 0x40 },
      { kind: "key", code: "ControlLeft", pressed: true },
      { kind: "key", code: "AltRight", pressed: true },
    ]);
  });

  it("sends Option+L on a Mac as @ without Alt", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("AltLeft", "Alt", { altKey: true }));
    expect(keys.keyDown(ev("KeyL", "@", { altKey: true }))).toEqual([
      { kind: "key", code: "AltLeft", pressed: false },
      { kind: "key", code: "KeyL", pressed: true, keysym: 0x40 },
      { kind: "key", code: "AltLeft", pressed: true },
    ]);
  });

  it("keeps Alt and Ctrl shortcuts as shortcuts", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("AltLeft", "Alt", { altKey: true }));
    expect(keys.keyDown(ev("KeyF", "f", { altKey: true }))).toEqual([
      { kind: "key", code: "KeyF", pressed: true, keysym: 0x66 },
    ]);
    // Ctrl+Z on a German keyboard is the key labelled Z (US position KeyY).
    keys.keyDown(ev("ControlLeft", "Control", { ctrlKey: true }));
    expect(keys.keyDown(ev("KeyY", "z", { ctrlKey: true }))).toEqual([
      { kind: "key", code: "KeyY", pressed: true, keysym: 0x7a },
    ]);
  });

  it("composes the ^ dead key locally: ^ then a types â", () => {
    const keys = new KeyTranslator();
    expect(tap(keys, ev("Backquote", "Dead"))).toEqual([]);
    expect(keys.keyDown(ev("KeyA", "â"))).toEqual([
      { kind: "key", code: "KeyA", pressed: true, keysym: 0xe2 },
    ]);
  });

  it("composes the ´ dead key locally: ´ then Space types ´", () => {
    const keys = new KeyTranslator();
    expect(keys.keyDown(ev("Equal", "Dead"))).toEqual([]);
    expect(keys.keyDown(ev("Space", "´"))).toEqual([
      { kind: "key", code: "Space", pressed: true, keysym: 0xb4 },
    ]);
    // The dead key's own key-up is swallowed with its key-down.
    expect(keys.keyUp(ev("Equal", "Dead"))).toEqual([]);
  });

  it("releases a key with the keysym it was pressed with", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("ShiftLeft", "Shift"));
    keys.keyDown(ev("Digit2", '"'));
    keys.keyUp(ev("ShiftLeft", "Shift"));
    expect(keys.keyUp(ev("Digit2", "2"))).toEqual([
      { kind: "key", code: "Digit2", pressed: false, keysym: 0x22 },
    ]);
  });

  it("keeps the press keysym across auto-repeat", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("KeyZ", "y"));
    expect(keys.keyDown(ev("KeyZ", "Y"))[0]).toMatchObject({ keysym: 0x79 });
  });

  it("sends non-printing keys by code only", () => {
    const keys = new KeyTranslator();
    expect(tap(keys, ev("Enter", "Enter"))).toEqual([
      { kind: "key", code: "Enter", pressed: true },
      { kind: "key", code: "Enter", pressed: false },
    ]);
  });

  it("releases everything it holds, with the pressed keysyms", () => {
    const keys = new KeyTranslator();
    keys.keyDown(ev("ShiftLeft", "Shift"));
    keys.keyDown(ev("KeyZ", "Y"));
    keys.keyDown(ev("Backquote", "Dead"));
    expect(keys.heldCount).toBe(2);
    expect(keys.releaseAll()).toEqual([
      { kind: "key", code: "ShiftLeft", pressed: false },
      { kind: "key", code: "KeyZ", pressed: false, keysym: 0x59 },
    ]);
    expect(keys.heldCount).toBe(0);
    // The dead key's pending key-up is forgotten too.
    expect(keys.keyUp(ev("Backquote", "Dead"))).toEqual([
      { kind: "key", code: "Backquote", pressed: false },
    ]);
  });
});

describe("modifierProducedCharacter", () => {
  it("leaves Meta combinations alone", () => {
    expect(modifierProducedCharacter(ev("KeyL", "@", { altKey: true, metaKey: true }))).toBe(false);
  });

  it("treats Linux AltGr characters as produced", () => {
    expect(modifierProducedCharacter(ev("Digit7", "{", { altGr: true }))).toBe(true);
  });
});
