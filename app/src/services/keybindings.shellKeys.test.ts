/** Which keys the shell keeps in a focused terminal while pass-through is on (#8909). */
import { describe, it, expect, afterEach } from "vitest";
import {
  actionStaysWithShell,
  clearOverrides,
  isShellReservedCombo,
  isShellReservedKey,
  setOverride,
  staysWithShell,
  withShiftForTerminal,
} from "./keybindings";

afterEach(() => clearOverrides());

describe("isShellReservedCombo", () => {
  it("matches what isShellReservedKey hands to the terminal", () => {
    const cases: Array<[KeyboardEventInit, { key: string; [m: string]: unknown }]> = [
      [
        { key: "r", code: "KeyR", ctrlKey: true },
        { key: "r", ctrl: true },
      ],
      [
        { key: "b", code: "KeyB", altKey: true },
        { key: "b", alt: true },
      ],
      [
        { key: "\\", code: "Backslash", ctrlKey: true },
        { key: "\\", ctrl: true },
      ],
      [
        { key: "]", code: "BracketRight", ctrlKey: true },
        { key: "]", ctrl: true },
      ],
      [
        { key: "R", code: "KeyR", ctrlKey: true, shiftKey: true },
        { key: "R", ctrl: true, shift: true },
      ],
      [
        { key: "r", code: "KeyR", metaKey: true },
        { key: "r", meta: true },
      ],
      [
        { key: "r", code: "KeyR", ctrlKey: true, altKey: true },
        { key: "r", ctrl: true, alt: true },
      ],
      [
        { key: "Tab", code: "Tab", ctrlKey: true },
        { key: "Tab", ctrl: true },
      ],
      [
        { key: "1", code: "Digit1", ctrlKey: true },
        { key: "1", ctrl: true },
      ],
    ];
    for (const [event, combo] of cases) {
      expect(isShellReservedCombo(combo)).toBe(
        isShellReservedKey(new KeyboardEvent("keydown", event))
      );
    }
  });
});

describe("staysWithShell", () => {
  it("is true for a Ctrl+letter on an action that fires in terminals", () => {
    expect(staysWithShell("open-settings", { key: "k", ctrl: true })).toBe(true);
    // A chord whose second key the shell keeps never completes there either.
    expect(
      staysWithShell("open-settings", [
        { key: "k", meta: true },
        { key: "x", ctrl: true },
      ])
    ).toBe(true);
  });

  it("is false for actions that never fire in a terminal or yield to it", () => {
    expect(staysWithShell("editor-save", { key: "s", ctrl: true })).toBe(false);
    expect(staysWithShell("edit-file-browser-path", { key: "l", ctrl: true })).toBe(false);
  });

  it("is false for Ctrl+Shift and Cmd combinations", () => {
    expect(staysWithShell("open-settings", { key: "K", ctrl: true, shift: true })).toBe(false);
    expect(staysWithShell("open-settings", { key: "k", meta: true })).toBe(false);
  });
});

describe("actionStaysWithShell", () => {
  it("follows the effective binding", () => {
    expect(actionStaysWithShell("open-settings")).toBe(false);
    setOverride("open-settings", { key: "r", ctrl: true });
    expect(actionStaysWithShell("open-settings")).toBe(true);
  });
});

describe("withShiftForTerminal", () => {
  it("adds Shift to the keys the shell keeps", () => {
    expect(withShiftForTerminal({ key: "r", ctrl: true })).toEqual({
      key: "R",
      ctrl: true,
      shift: true,
    });
    expect(
      withShiftForTerminal([
        { key: "k", meta: true },
        { key: "b", alt: true },
      ])
    ).toEqual([
      { key: "k", meta: true },
      { key: "B", alt: true, shift: true },
    ]);
  });
});
