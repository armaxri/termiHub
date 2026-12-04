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

import { DEFAULT_FONT_FAMILY, DEFAULT_TERMINAL_FACE } from "./terminalDefaults";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const fontsCss = readFileSync(join(repoRoot, "src", "styles", "fonts.css"), "utf8");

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
      expect(existsSync(join(repoRoot, "public", url))).toBe(true);
    }
  });
});
