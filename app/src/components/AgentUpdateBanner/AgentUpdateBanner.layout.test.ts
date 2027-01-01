/**
 * update-1 (#7524): in the narrow sidebar "Later" floated alone on a line
 * above the primary. The actions share one row, and stack at full width (the
 * primary on top) when the strip is too narrow for both. The sidebar's resize
 * handle shows one highlight when focused, not a bar plus a ring.
 *
 * jsdom evaluates no container queries, so the stylesheets are read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("app/src/components/AgentUpdateBanner/AgentUpdateBanner.css", "utf8");
const appCss = readFileSync("app/src/App.css", "utf8");

/** The declarations of the first top-level rule for `selector` in `source`. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return source.match(new RegExp(`\\n${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

describe("agent update strip actions (update-1, #7524)", () => {
  it("keeps Later and the primary on one row", () => {
    expect(rule(css, ".agent-update-banner")).toMatch(
      /container:\s*agent-update-banner\s*\/\s*inline-size/
    );
    expect(rule(css, ".agent-update-banner__actions")).toMatch(/flex-wrap:\s*nowrap/);
  });

  it("stacks them at full width, the primary on top, when narrow", () => {
    const narrow = css.match(
      /@container agent-update-banner \(max-width: \d+px\)\s*\{\s*\.agent-update-banner__actions\s*\{([^}]*)\}/
    )?.[1];
    expect(narrow).toBeDefined();
    expect(narrow).toMatch(/flex-direction:\s*column-reverse/);
    expect(narrow).toMatch(/align-items:\s*stretch/);
  });
});

describe("the shared resize handle focus (update-1, #7524; #10050)", () => {
  it("draws no ring beside its lit bar", () => {
    const rules = [...appCss.matchAll(/\n\.resize-handle:focus-visible\s*\{([^}]*)\}/g)];
    expect(rules.some((m) => /outline:\s*none/.test(m[1]))).toBe(true);
  });
});

describe("the shared resize handle at rest (update-divider-1, #7548; #10050)", () => {
  const variables = readFileSync("app/src/styles/variables.css", "utf8");

  it("shows no bar at rest", () => {
    expect(rule(appCss, ".resize-handle")).toMatch(/background:\s*var\(--resize-handle-color\)/);
    expect(variables).toMatch(/--resize-handle-color:\s*transparent;/);
  });

  it("lights only on hover, drag or keyboard focus, never on a pointer's focus", () => {
    const lit = [...appCss.matchAll(/([^{}]+)\{[^}]*var\(--resize-handle-hover-color\)[^}]*\}/g)]
      .flatMap((m) => m[1].split(","))
      .map((s) => s.trim())
      .filter((s) => s.startsWith(".resize-handle"));
    // The shared handle (#10050); `data-separator="active"` is a split divider's drag.
    expect(lit.sort()).toEqual(
      [
        ".resize-handle--active",
        '.resize-handle[data-separator="active"]',
        ".resize-handle:focus-visible",
        ".resize-handle:hover",
      ].sort()
    );
  });
});
