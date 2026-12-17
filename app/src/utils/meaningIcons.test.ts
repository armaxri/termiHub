/**
 * The meaning-icon map (#8078): the generic "terminal" and "command" meanings
 * have their own glyphs, never a connection type's glyph, so the SSH glyph
 * means SSH and nothing else.
 */
import { describe, it, expect } from "vitest";
import { MEANING_ICONS } from "./meaningIcons";
import { getConnectionTypeIconInfo } from "./connectionIcons";
import { OPTIONAL_ITEMS, REQUIRED_ITEMS } from "@/components/ActivityBar/activityBarItems";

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

  it("draws Services, a remote host and a command line with their own glyphs (#8089)", () => {
    const agent = getConnectionTypeIconInfo("remote").component;
    const shell = getConnectionTypeIconInfo("local").component;
    for (const meaning of ["service", "host", "commandLine"] as const) {
      expect(MEANING_ICONS[meaning]).toBeDefined();
      expect(MEANING_ICONS[meaning]).not.toBe(agent);
      expect(MEANING_ICONS[meaning]).not.toBe(shell);
    }
  });

  it("gives the Services view the service glyph, one no other view draws (#8089)", () => {
    const items = [...REQUIRED_ITEMS, ...OPTIONAL_ITEMS];
    const services = items.find((item) => item.view === "services");
    expect(services?.icon).toBe(MEANING_ICONS.service);
    expect(items.filter((item) => item.icon === MEANING_ICONS.service)).toHaveLength(1);
  });
});
