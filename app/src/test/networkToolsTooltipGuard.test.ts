// @vitest-environment node
/**
 * No native tooltips in the network tool panels (#9813). The Copy results
 * button and the Run on bar used native `title=` hints: the Copy button now
 * uses the shared `Button`'s `tooltip` prop, and the Run on bar already shows
 * its reason inline, so it needs no hover hint. `Button` forwards a `title` to
 * the DOM, so a `title=` on it counts as native too.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button"];

/**
 * Network tool files that still carry a native `title=`, from before this
 * guard. This list may only shrink: fix a file, then take it off.
 */
const KNOWN_OFFENDERS = new Set(["components/NetworkTools/NetworkToolHistoryRow.tsx"]);

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("network tool panels: no native tooltips (#9813)", () => {
  const files = componentSources("components/NetworkTools");

  it("finds the components", () => {
    expect(files).toContain("components/NetworkTools/CopyResultsButton.tsx");
    expect(files).toContain("components/NetworkTools/NetworkToolRunLocation.tsx");
  });

  it("puts no native title= on an element or a Button", () => {
    const offenders = files.filter((f) => !KNOWN_OFFENDERS.has(f)).flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("keeps the known-offender list current: a fixed file comes off it", () => {
    const fixed = [...KNOWN_OFFENDERS].filter((file) => offendersIn(file).length === 0);
    expect(fixed).toEqual([]);
  });
});
