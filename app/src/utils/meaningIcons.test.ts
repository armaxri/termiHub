/**
 * The meaning-icon map (#8078): the generic "terminal" and "command" meanings
 * have their own glyphs, never a connection type's glyph, so the SSH glyph
 * means SSH and nothing else.
 */
import { describe, it, expect } from "vitest";
import { MEANING_ICONS } from "./meaningIcons";
import { getConnectionTypeIconInfo } from "./connectionIcons";

const BUILTIN_TYPES = ["local", "ssh", "serial", "telnet", "docker", "vnc", "rdp", "remote"];

describe("meaning icons (#8078)", () => {
  it("never borrows a connection type's glyph", () => {
    const typeGlyphs = BUILTIN_TYPES.map((t) => getConnectionTypeIconInfo(t).component);
    const borrowed = Object.entries(MEANING_ICONS)
      .filter(([, glyph]) => typeGlyphs.includes(glyph))
      .map(([meaning]) => meaning);
    expect(borrowed).toEqual([]);
  });

  it("gives each meaning its own glyph", () => {
    const glyphs = Object.values(MEANING_ICONS);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it("draws the generic terminal as a terminal pane, not the SSH or local-shell glyph", () => {
    expect(MEANING_ICONS.terminal).not.toBe(getConnectionTypeIconInfo("ssh").component);
    expect(MEANING_ICONS.terminal).not.toBe(getConnectionTypeIconInfo("local").component);
  });
});
