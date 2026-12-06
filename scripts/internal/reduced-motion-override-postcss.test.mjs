// @vitest-environment node
import { describe, it, expect } from "vitest";
import { preprocessCSS, resolveConfig } from "vite";
import {
  reducedMotionOverride,
  remainingParams,
  scopeSelector,
} from "./reduced-motion-override-postcss.mjs";

const APP_FILE = "/repo/src/components/Example.css";

async function transform(css, file = APP_FILE) {
  const config = await resolveConfig(
    {
      configFile: false,
      logLevel: "silent",
      css: { postcss: { plugins: [reducedMotionOverride()] } },
    },
    "build"
  );
  const { code } = await preprocessCSS(css, file, config);
  return code.replace(/\s+/g, " ").trim();
}

describe("scopeSelector", () => {
  it("prefixes a plain selector with a zero-specificity root scope", () => {
    expect(scopeSelector(".spin", '[data-reduce-motion="on"]')).toBe(
      ':where(:root[data-reduce-motion="on"]) .spin'
    );
  });

  it("puts the attribute on a root selector itself", () => {
    expect(scopeSelector(":root", ':not([data-reduce-motion="off"])')).toBe(
      ':root:where(:not([data-reduce-motion="off"]))'
    );
    expect(scopeSelector("html body", '[data-reduce-motion="on"]')).toBe(
      'html:where([data-reduce-motion="on"]) body'
    );
  });
});

describe("remainingParams", () => {
  const reduce = /\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/;

  it("returns empty for the bare query and the rest for an `and` combination", () => {
    expect(remainingParams("(prefers-reduced-motion: reduce)", reduce)).toBe("");
    expect(remainingParams("(prefers-reduced-motion: reduce) and (max-width: 600px)", reduce)).toBe(
      "(max-width: 600px)"
    );
  });

  it("refuses combinations it cannot rewrite", () => {
    expect(remainingParams("(prefers-reduced-motion: reduce), print", reduce)).toBeNull();
    expect(remainingParams("not all and (prefers-reduced-motion: reduce)", reduce)).toBeNull();
  });
});

describe("reducedMotionOverride (#6550)", () => {
  it("gates a reduce block on the setting not being off and forces a copy when on", async () => {
    const out = await transform(
      "@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }"
    );
    expect(out).toContain(
      '@media (prefers-reduced-motion: reduce) { :where(:root:not([data-reduce-motion="off"])) .spin { animation: none; } }'
    );
    expect(out).toContain(':where(:root[data-reduce-motion="on"]) .spin { animation: none; }');
  });

  it("mirrors a no-preference block: gated on not on, forced when off", async () => {
    const out = await transform(
      "@media (prefers-reduced-motion: no-preference) { .fade { transition: opacity 1s; } }"
    );
    expect(out).toContain(':where(:root:not([data-reduce-motion="on"])) .fade');
    expect(out).toContain(
      ':where(:root[data-reduce-motion="off"]) .fade { transition: opacity 1s; }'
    );
  });

  it("keeps the other media conditions on the forced copy", async () => {
    const out = await transform(
      "@media (prefers-reduced-motion: reduce) and (max-width: 600px) { .a { transition: none; } }"
    );
    expect(out).toContain(
      '@media (max-width: 600px) { :where(:root[data-reduce-motion="on"]) .a { transition: none; } }'
    );
  });

  it("leaves keyframe steps and unrelated rules alone", async () => {
    const out = await transform(
      ".b { color: red; } @media (prefers-reduced-motion: reduce) { @keyframes k { from { opacity: 0; } } }"
    );
    expect(out).toContain(".b { color: red; }");
    expect(out).toContain("from { opacity: 0; }");
    expect(out).not.toContain(':where(:root:not([data-reduce-motion="off"])) from');
  });

  it("does not rewrite dependency stylesheets", async () => {
    const css = "@media (prefers-reduced-motion: reduce) { .x { animation: none; } }";
    const out = await transform(css, "/repo/node_modules/lib/style.css");
    expect(out).not.toContain("data-reduce-motion");
  });
});
