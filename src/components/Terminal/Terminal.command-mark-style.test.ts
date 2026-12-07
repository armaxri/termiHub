/**
 * Style contract for the OSC 133 command-mark gutter bar (#5563, #5640).
 *
 * The product-run UI review found the marks were 2px slivers painted at 75%
 * opacity (the failure red fell to ~3.7:1) and that their exit-code tooltip
 * could never show because the bar ignored the pointer (#5563). A later review
 * (#5640) found the bar touched the prompt text and that success and failure
 * differed only by hue, which red-green colour-blind users cannot tell apart.
 * The next review (#5854 R-078) found 3px bars still too thin to see and hover,
 * and the dashed failure bar looking like the solid one at a normal distance.
 * jsdom does not lay out or cascade, so this pins the stylesheet rules that
 * fix it. The colours' contrast is graded per theme in
 * `themes/themeStateContrast.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const terminalCss = readFileSync(join(SRC_DIR, "components/Terminal/Terminal.css"), "utf8");
const variablesCss = readFileSync(join(SRC_DIR, "styles/variables.css"), "utf8");

/** The declaration block of the first rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector} exists`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

/** The px value of a `--name: Npx;` token in variables.css. */
function pxToken(name: string): number {
  const match = variablesCss.match(new RegExp(`${name}:\\s*(\\d+)px;`));
  expect(match, `token ${name} is a px value`).not.toBeNull();
  return Number(match![1]);
}

const MARK = ".terminal-container .xterm-decoration.terminal-command-mark";

describe("command-mark gutter bar style (#5563)", () => {
  it("is 5px wide via the shared token (#5854: 3px was too thin)", () => {
    expect(ruleBody(terminalCss, MARK)).toMatch(
      /width:\s*var\(--terminal-command-mark-width\)\s*!important/
    );
    expect(pxToken("--terminal-command-mark-width")).toBe(5);
  });

  it("paints at full strength (no opacity) and takes the pointer for its tooltip", () => {
    const body = ruleBody(terminalCss, MARK);
    expect(body).not.toMatch(/opacity/);
    expect(body).not.toMatch(/pointer-events:\s*none/);
  });

  it("uses the full-strength status tokens", () => {
    expect(ruleBody(terminalCss, `${MARK}--success`)).toMatch(
      /background-color:\s*var\(--color-success\);/
    );
    expect(ruleBody(terminalCss, `${MARK}--failure`)).toMatch(
      /background-color:\s*var\(--color-error\);/
    );
  });
});

describe("command-mark gutter and shape (#5640)", () => {
  it("reserves a 6-8px gutter between the bar and the prompt text", () => {
    const gutter = pxToken("--terminal-command-mark-gutter");
    expect(gutter).toBeGreaterThanOrEqual(6);
    expect(gutter).toBeLessThanOrEqual(8);
    // The bar sits a full bar-plus-gutter left of the cell grid...
    expect(ruleBody(terminalCss, MARK)).toMatch(
      /left:\s*calc\(\s*\(var\(--terminal-command-mark-width\)\s*\+\s*var\(--terminal-command-mark-gutter\)\)\s*\*\s*-1\s*\)/
    );
    // ...and the .xterm left padding is wide enough to hold the inset, bar and gutter.
    expect(variablesCss).toMatch(
      /--terminal-text-inset-left:\s*calc\(\s*var\(--terminal-command-mark-inset\)\s*\+\s*var\(--terminal-command-mark-width\)\s*\+\s*var\(--terminal-command-mark-gutter\)\s*\);/
    );
    expect(ruleBody(terminalCss, ".terminal-container .xterm")).toMatch(
      /padding:\s*0\s+var\(--spacing-sm\)\s+0\s+var\(--terminal-text-inset-left\);/
    );
  });

  it("draws failure as an exclamation mark and success as a solid bar (#6697, not colour alone)", () => {
    const failure = ruleBody(terminalCss, `${MARK}--failure`);
    for (const prefix of ["-webkit-mask", "mask"]) {
      const re = (prop: string) => new RegExp(`(^|[^-])${prefix}-${prop}:\\s*([^;]+);`);
      // Two opaque layers, the stem and the dot, so the bar is broken by a gap.
      const image = re("image").exec(failure)?.[2] ?? "";
      expect(image.match(/linear-gradient\(black, black\)/g)).toHaveLength(2);
      const size = (re("size").exec(failure)?.[2] ?? "").replace(/\s+/g, " ");
      // The stem is a narrow line (#6794) as tall as the row less the dot and
      // the gap; the dot is a square as wide as the bar.
      expect(size).toMatch(
        /^var\(--terminal-command-mark-bang-stem\) calc\(\s?100% - var\(--terminal-command-mark-bang-dot\) - var\(--terminal-command-mark-bang-gap\)\s?\), 100% var\(--terminal-command-mark-bang-dot\)$/
      );
      const position = (re("position").exec(failure)?.[2] ?? "").replace(/\s+/g, " ");
      expect(position).toBe("top center, bottom left");
      expect(re("repeat").exec(failure)?.[2]).toBe("no-repeat");
      // The layers are laid out inside the row gap (#6794).
      expect(re("origin").exec(failure)?.[2]).toBe("padding-box");
    }
    expect(ruleBody(terminalCss, `${MARK}--success`)).not.toMatch(/mask/);
  });

  it("leaves a gap a glance can see between the stem and a square dot", () => {
    expect(variablesCss).toMatch(
      /--terminal-command-mark-bang-dot:\s*var\(--terminal-command-mark-width\);/
    );
    const gap = pxToken("--terminal-command-mark-bang-gap");
    // At least 3px so the break survives a 1x display; at most the dot, so the
    // stem keeps most of the row and the mark still reads as one symbol.
    expect(gap).toBeGreaterThanOrEqual(3);
    expect(gap).toBeLessThanOrEqual(pxToken("--terminal-command-mark-width"));
  });

  it("draws the stem narrower than the dot, so the shape is not a bar with a break (#6794)", () => {
    const stem = pxToken("--terminal-command-mark-bang-stem");
    expect(stem).toBeGreaterThanOrEqual(2);
    expect(stem).toBeLessThan(pxToken("--terminal-command-mark-width"));
  });

  it("drops the old notch tokens (#6697)", () => {
    expect(variablesCss).not.toMatch(/--terminal-command-mark-notch-height/);
    expect(variablesCss).not.toMatch(/--terminal-command-mark-spine/);
  });
});

describe("command-mark row gap (#6794)", () => {
  // A failure followed by its successful retry used to touch: the failure's
  // dot ran into the success bar, and without colour the pair read as one bar.
  it("keeps every mark off the top and bottom edges of its rows", () => {
    expect(variablesCss).toMatch(/--terminal-command-mark-row-gap:\s*var\(--spacing-xxs\);/);
    const body = ruleBody(terminalCss, MARK);
    // The gap is a transparent border inside the row height xterm sets...
    expect(body).toMatch(/box-sizing:\s*border-box;/);
    expect(body).toMatch(
      /border-block:\s*var\(--terminal-command-mark-row-gap\)\s+solid\s+transparent;/
    );
    // ...that the mark's paint stays out of.
    expect(body).toMatch(/background-clip:\s*padding-box;/);
  });
});

describe("command marks in horizontal-scroll mode (#5693)", () => {
  // The marks are drawn inside .xterm-screen at a negative left. Horizontal
  // mode used to drop the .xterm left padding and clip .xterm-screen, which
  // cut the marks off entirely.
  it("keeps the command-mark inset and gutter as the .xterm left padding", () => {
    expect(ruleBody(terminalCss, ".terminal-horizontal-scroll .xterm")).toMatch(
      /padding:\s*0\s+0\s+calc\(var\(--hscroll-bar\)\s*\+\s*var\(--spacing-xs\)\)\s+var\(--terminal-text-inset-left\);/
    );
  });

  it("clips the wide rows at the .xterm padding box, not at the screen", () => {
    expect(ruleBody(terminalCss, ".terminal-horizontal-scroll .xterm")).toMatch(
      /overflow:\s*clip;/
    );
    expect(terminalCss).not.toMatch(/\.terminal-horizontal-scroll \.xterm-screen\s*\{/);
  });

  it("does not inset the scroll viewport on the left on top of the padding", () => {
    expect(ruleBody(terminalCss, ".terminal-scroll-viewport.terminal-horizontal-scroll")).toMatch(
      /left:\s*0;/
    );
  });
});

describe("command-mark hover area (#5854)", () => {
  const hit = () => ruleBody(terminalCss, `${MARK}::after`);

  it("covers the whole left padding: inset, bar and gutter", () => {
    expect(hit()).toMatch(/content:\s*"";/);
    expect(hit()).toMatch(/position:\s*absolute;/);
    expect(hit()).toMatch(/left:\s*calc\(var\(--terminal-command-mark-inset\)\s*\*\s*-1\);/);
    expect(hit()).toMatch(/right:\s*calc\(var\(--terminal-command-mark-gutter\)\s*\*\s*-1\);/);
  });

  it("is at least 24px tall (WCAG 2.2 SC 2.5.8) and centred on the prompt row", () => {
    expect(pxToken("--terminal-command-mark-hit-min-height")).toBeGreaterThanOrEqual(24);
    expect(hit()).toMatch(
      /height:\s*max\(100%,\s*var\(--terminal-command-mark-hit-min-height\)\);/
    );
    expect(hit()).toMatch(
      /top:\s*calc\(\(100%\s*-\s*max\(100%,\s*var\(--terminal-command-mark-hit-min-height\)\)\)\s*\/\s*2\);/
    );
  });

  it("is transparent: it adds hover reach, never paint", () => {
    expect(hit()).not.toMatch(/background|border|box-shadow/);
  });
});
