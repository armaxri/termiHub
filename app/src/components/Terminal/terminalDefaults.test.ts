/**
 * The default terminal font stack leads with a bundled face whose `-` and `:`
 * hold up at 1x/1.5x (#6380).
 *
 * MesloLGS (Menlo's design) used to lead: its hyphen spans 86 % of the advance
 * and filled xterm's floored cell, so `2026-12-04` read `2026–12–04`. The
 * rendered proof is tests/visual/terminalGlyphs*.spec.ts; this pins the stack
 * and that the face it names is really bundled, at both weights.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_LINE_HEIGHT,
  DEFAULT_TERMINAL_FACE,
  MAX_LINE_HEIGHT,
  MIN_LINE_HEIGHT,
  terminalLineHeight,
} from "./terminalDefaults";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const fontsCss = readFileSync(join(repoRoot, "app", "src", "styles", "fonts.css"), "utf8");

/** The families of the stack, unquoted, in order. */
const families = DEFAULT_FONT_FAMILY.split(",").map((f) => f.trim().replace(/^'|'$/g, ""));

/** Every `@font-face` block that declares `family`, as { weight, url }. */
function faces(family: string): Array<{ weight: string; url: string }> {
  return [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)]
    .map((m) => m[1])
    .filter((body) => body.includes(`font-family: "${family}"`))
    .map((body) => ({
      weight: /font-weight:\s*([^;]+);/.exec(body)?.[1].trim() ?? "",
      url: /url\("([^"]+)"\)/.exec(body)?.[1] ?? "",
    }));
}

describe("the default terminal font stack (#6380)", () => {
  it("leads with the bundled face", () => {
    expect(families[0]).toBe(DEFAULT_TERMINAL_FACE);
    expect(DEFAULT_TERMINAL_FACE).toBe("DejaVuSansM Nerd Font Mono");
  });

  it("no longer leads with MesloLGS, whose hyphen fills the cell", () => {
    expect(families.indexOf("MesloLGS Nerd Font Mono")).toBeGreaterThan(0);
  });

  it("ends with the generic monospace family", () => {
    expect(families[families.length - 1]).toBe("monospace");
  });

  it("bundles the leading face at regular and bold weight", () => {
    const declared = faces(DEFAULT_TERMINAL_FACE);
    expect(declared.map((f) => f.weight).sort()).toEqual(["400", "700"]);
    for (const { url } of declared) {
      expect(url).toMatch(/^\/fonts\/.+\.woff2$/);
      expect(existsSync(join(repoRoot, "app", "public", url))).toBe(true);
    }
  });
});

describe("terminalLineHeight (#7137)", () => {
  it("never goes below 1, which xterm rejects", () => {
    expect(MIN_LINE_HEIGHT).toBe(1);
    expect(terminalLineHeight(0.8)).toBe(1);
    expect(terminalLineHeight(0.99)).toBe(1);
  });

  it("keeps a value inside the range and clamps one above it", () => {
    expect(terminalLineHeight(1.4)).toBe(1.4);
    expect(terminalLineHeight(3)).toBe(MAX_LINE_HEIGHT);
  });

  it("uses the default for a missing or non-numeric value", () => {
    expect(terminalLineHeight(undefined)).toBe(DEFAULT_LINE_HEIGHT);
    expect(terminalLineHeight(null)).toBe(DEFAULT_LINE_HEIGHT);
    expect(terminalLineHeight(Number.NaN)).toBe(DEFAULT_LINE_HEIGHT);
  });
});
