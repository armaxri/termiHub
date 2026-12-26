// @vitest-environment node
/**
 * No raw smooth scroll (#9026). An explicit `behavior: "smooth"` in script
 * overrides the CSS `scroll-behavior: auto` guard in `styles/animations.css`,
 * so it keeps animating with Reduce motion on (OS or Settings ▸ Accessibility).
 * Every script scroll that wants to animate goes through
 * `scrollIntoViewRespectingMotion` in `utils/reduceMotion.ts`; a component
 * that spells `"smooth"` itself fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The one place allowed to ask for a smooth scroll. */
const OWNER = "utils/reduceMotion.ts";

/** Every non-test source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "__mocks__") continue;
      out.push(...sources(rel));
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

/** A smooth scroll behaviour spelled in code (quoted, any quote style). */
const RAW_SMOOTH = /["'`]smooth["'`]/;

/** The raw smooth scrolls in `source`, with their line numbers. */
export function rawSmoothScrolls(source: string): string[] {
  const found: string[] = [];
  source.split("\n").forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, "");
    if (/^\s*\*/.test(code)) return;
    if (RAW_SMOOTH.test(code)) found.push(`${i + 1}: ${line.trim()}`);
  });
  return found;
}

describe("smooth scroll guard (#9026)", () => {
  it("flags a raw smooth scroll and leaves comments alone", () => {
    expect(rawSmoothScrolls('el.scrollIntoView({ behavior: "smooth" });')).toHaveLength(1);
    expect(rawSmoothScrolls("list.scrollTo({ top: 0, behavior: 'smooth' });")).toHaveLength(1);
    expect(rawSmoothScrolls('scrollIntoViewRespectingMotion(el, { block: "start" });')).toEqual([]);
    expect(rawSmoothScrolls('// never behavior: "smooth" here')).toEqual([]);
    expect(rawSmoothScrolls(' * An explicit `behavior: "smooth"` overrides CSS.')).toEqual([]);
  });

  it("has no raw smooth scroll outside the shared helper", () => {
    const offenders: string[] = [];
    for (const rel of sources("")) {
      if (rel === OWNER) continue;
      for (const hit of rawSmoothScrolls(readFileSync(`${SRC}${rel}`, "utf8"))) {
        offenders.push(`${rel}:${hit}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the helper's own smooth scroll", () => {
    expect(rawSmoothScrolls(readFileSync(`${SRC}${OWNER}`, "utf8"))).not.toEqual([]);
  });
});
