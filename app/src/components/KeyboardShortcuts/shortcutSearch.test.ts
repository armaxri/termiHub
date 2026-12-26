import { describe, it, expect, vi } from "vitest";
import {
  formatKeyQuery,
  isKeyQuery,
  keyNames,
  keyTextMatchesQuery,
  shortcutMatchesQuery,
} from "./shortcutSearch";

describe("keyNames (#6905)", () => {
  it("reads '+' and spaces alike, any case", () => {
    expect(keyNames("Ctrl+Shift+W")).toEqual(["ctrl", "shift", "w"]);
    expect(keyNames("ctrl shift w")).toEqual(["ctrl", "shift", "w"]);
    expect(keyNames("CTRL + shift+w")).toEqual(["ctrl", "shift", "w"]);
  });

  it("reads macOS symbols, also written together", () => {
    expect(keyNames("⌘⇧P")).toEqual(["cmd", "shift", "p"]);
    expect(keyNames("⌃⌥ ←")).toEqual(["ctrl", "alt", "left"]);
    expect(keyNames("Command Option Esc")).toEqual(["cmd", "alt", "esc"]);
  });

  it("reads the German key names", () => {
    expect(keyNames("Strg+Umschalt+W")).toEqual(["ctrl", "shift", "w"]);
    expect(keyNames("Entf Einfg Pos1 Ende Leertaste Eingabe Rücktaste")).toEqual([
      "delete",
      "insert",
      "home",
      "end",
      "space",
      "enter",
      "backspace",
    ]);
  });

  it("reads the '+' key as the '=' key bindings name, but not a trailing separator", () => {
    expect(keyNames("Ctrl++")).toEqual(["ctrl", "="]);
    expect(keyNames("Strg +")).toEqual(["ctrl", "="]);
    expect(keyNames("ctrl+")).toEqual(["ctrl"]);
  });
});

describe("keyTextMatchesQuery (#6905)", () => {
  it("finds a combo by all of the keys named", () => {
    expect(keyTextMatchesQuery("Ctrl+Shift+W", "ctrl shift w")).toBe(true);
    expect(keyTextMatchesQuery("Ctrl+Shift+W", "Ctrl+W")).toBe(true);
    expect(keyTextMatchesQuery("Ctrl+Shift+W", "Alt+W")).toBe(false);
  });

  it("names keys whole: F1 is not F10", () => {
    expect(keyTextMatchesQuery("F1", "F1")).toBe(true);
    expect(keyTextMatchesQuery("F10", "F1")).toBe(false);
  });

  it("matches each alternative on its own, a chord as one", () => {
    expect(keyTextMatchesQuery("Cmd+P / Cmd+Shift+P", "⌘⇧P")).toBe(true);
    expect(keyTextMatchesQuery("Cmd+P / Ctrl+Shift+X", "cmd x")).toBe(false);
    expect(keyTextMatchesQuery("Cmd+K Cmd+S", "cmd k s")).toBe(true);
    // The shown chord joins its steps with ", then " (#8406); the words are no keys.
    expect(keyTextMatchesQuery("Cmd+K, then Cmd+S", "cmd k s")).toBe(true);
    expect(keyTextMatchesQuery("Cmd+K, then Cmd+S", "then")).toBe(false);
  });

  it("finds the text-size key by the German '+' key", () => {
    expect(keyTextMatchesQuery("Ctrl+=", "Strg++")).toBe(true);
    expect(keyTextMatchesQuery("Ctrl+Shift+=", "Strg+Umschalt++")).toBe(true);
  });

  it("finds arrow keys by name or arrow", () => {
    expect(keyTextMatchesQuery("Ctrl+Shift+←", "ctrl shift left")).toBe(true);
    expect(keyTextMatchesQuery("Alt+Up", "alt ↑")).toBe(true);
  });

  it("matches nothing for a search without keys", () => {
    expect(keyTextMatchesQuery("Ctrl+W", "   ")).toBe(false);
  });
});

describe("shortcutMatchesQuery (#6905)", () => {
  it("still finds words as a substring", () => {
    expect(shortcutMatchesQuery(["Close tab"], ["Ctrl+W"], "clo")).toBe(true);
  });

  it("finds the key text as written and normalised", () => {
    expect(shortcutMatchesQuery(["Close tab"], ["Ctrl+W"], "Ctrl+W")).toBe(true);
    expect(shortcutMatchesQuery(["Close tab"], ["Ctrl+W"], "strg w")).toBe(true);
    expect(shortcutMatchesQuery(["Close tab"], ["Ctrl+W"], "alt w")).toBe(false);
  });

  it("matches everything for an empty search", () => {
    expect(shortcutMatchesQuery(["Close tab"], [], "  ")).toBe(true);
  });
});

describe("isKeyQuery (#9143)", () => {
  it("reads modifiers, symbols, '+' and function keys as keys", () => {
    for (const query of ["ctrl shift w", "⌘⇧P", "Strg+K", "Option", "F5", "cmd+"]) {
      expect(isKeyQuery(query), query).toBe(true);
    }
  });

  it("reads words, also words that name a key, as words", () => {
    for (const query of ["", "toggle sidebar", "tab", "end", "delete", "a", "new tab"]) {
      expect(isKeyQuery(query), query).toBe(false);
    }
  });
});

describe("formatKeyQuery (#9143)", () => {
  it("writes a key search as the app writes keys, modifiers first", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
    expect(formatKeyQuery("⌘⇧P")).toBe("Shift+Cmd+P");
    expect(formatKeyQuery("strg umschalt w")).toBe("Ctrl+Shift+W");
    expect(formatKeyQuery("p option")).toBe("Option+P");
    expect(formatKeyQuery("f5")).toBe("F5");
    vi.restoreAllMocks();
  });

  it("names and orders the modifiers as macOS does, and as Windows/Linux do (#9144)", () => {
    expect(formatKeyQuery("cmd shift alt ctrl k", true)).toBe("Ctrl+Option+Shift+Cmd+K");
    expect(formatKeyQuery("alt shift ctrl k", false)).toBe("Ctrl+Shift+Alt+K");
  });
});

describe("finding a key by its macOS name (#9144)", () => {
  it("finds a key shown with Option by option, opt, alt and ⌥", () => {
    for (const query of ["option", "opt w", "Option+Cmd+W", "alt cmd w", "⌥⌘W"]) {
      expect(keyTextMatchesQuery("Option+Cmd+W", query), query).toBe(true);
    }
    expect(keyTextMatchesQuery("Option+Cmd+W", "option shift")).toBe(false);
  });

  it("finds a shortcut row shown with Option by option", () => {
    expect(shortcutMatchesQuery(["Close panel"], ["Option+Cmd+W"], "option")).toBe(true);
    expect(shortcutMatchesQuery(["Close panel"], ["Cmd+W"], "option")).toBe(false);
  });
});
