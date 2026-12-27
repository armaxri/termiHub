import { describe, expect, it } from "vitest";

import { findOptionAriaKeyShortcut, findOptionCombo, findOptionKey } from "./findKey";

function key(init: Partial<KeyboardEvent> & { altGraph?: boolean }) {
  const { altGraph, ...rest } = init;
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    getModifierState: (k: string) => k === "AltGraph" && altGraph === true,
    ...rest,
  };
}

describe("findOptionKey (#9457)", () => {
  it("reads Alt+C / Alt+W / Alt+R off macOS, the editor's find keys", () => {
    expect(findOptionKey(key({ key: "c", code: "KeyC", altKey: true }), false)).toBe(
      "caseSensitive"
    );
    expect(findOptionKey(key({ key: "w", code: "KeyW", altKey: true }), false)).toBe("wholeWord");
    expect(findOptionKey(key({ key: "r", code: "KeyR", altKey: true }), false)).toBe("regex");
  });

  it("reads Cmd+Option+C on macOS, from the physical key when Option types a character", () => {
    expect(findOptionKey(key({ key: "ç", code: "KeyC", altKey: true, metaKey: true }), true)).toBe(
      "caseSensitive"
    );
    // Option alone types a character on macOS.
    expect(findOptionKey(key({ key: "ç", code: "KeyC", altKey: true }), true)).toBeNull();
  });

  it("ignores AltGr, extra modifiers and other letters", () => {
    expect(
      findOptionKey(key({ key: "c", code: "KeyC", altKey: true, altGraph: true }), false)
    ).toBeNull();
    expect(
      findOptionKey(key({ key: "c", code: "KeyC", altKey: true, ctrlKey: true }), false)
    ).toBeNull();
    expect(
      findOptionKey(key({ key: "C", code: "KeyC", altKey: true, shiftKey: true }), false)
    ).toBeNull();
    expect(findOptionKey(key({ key: "x", code: "KeyX", altKey: true }), false)).toBeNull();
    expect(findOptionKey(key({ key: "c", code: "KeyC" }), false)).toBeNull();
  });

  it("names the keys per platform", () => {
    expect(findOptionCombo("regex", false)).toEqual({ key: "R", alt: true });
    expect(findOptionCombo("regex", true)).toEqual({ key: "R", alt: true, meta: true });
    expect(findOptionAriaKeyShortcut("wholeWord", false)).toBe("Alt+W");
    expect(findOptionAriaKeyShortcut("wholeWord", true)).toBe("Meta+Alt+W");
  });
});
