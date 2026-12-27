/**
 * Two cues that borrowed another state's look (#9458, #9459).
 *
 * - The visual bell drew the active pane's frame (an inset ring at the focus
 *   ring width in the accent, `Highlight` in forced colours), so a ringing
 *   pane looked like it had just taken focus. It is now a wash of the surface,
 *   never a frame, and in forced colours the corner bell chip stands in.
 * - The toolbar's Broadcasting chip was the run chip's accent blue; every
 *   other broadcast cue is `--broadcast-accent`.
 *
 * jsdom lays nothing out, so the stylesheets are read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const fold = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
const read = (path: string) => fold(readFileSync(`app/src/${path}`, "utf8"));

const terminalCss = read("components/Terminal/Terminal.css");
const chipCss = read("components/Terminal/TerminalBellChip.css");
const viewCss = read("components/Terminal/TerminalView.css");

/** Every declaration block whose selector list contains `selector`, joined. */
function rulesFor(css: string, selector: string): string {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) out.push(m[2]);
  }
  return out.join(" ");
}

/** The body of every `@media <query>` block in `css`, braces balanced. */
function mediaBlocks(css: string, query: RegExp): string {
  const out: string[] = [];
  const re = new RegExp(`@media\\s*${query.source}\\s*\\{`, "g");
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const open = css.indexOf("{", m.index);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        out.push(css.slice(open + 1, i));
        break;
      }
    }
  }
  return out.join(" ");
}

describe("the visual bell is not the active-pane frame (#9458)", () => {
  const flash = rulesFor(terminalCss, ".terminal-bell-flash::after");

  it("washes the surface in the bell mark's colour", () => {
    expect(flash).toMatch(
      /background-color: color-mix\(in srgb, var\(--text-accent\) \d+%, transparent\)/
    );
  });

  it("draws no frame: no ring, outline or border", () => {
    expect(flash).not.toMatch(/box-shadow|outline|border/);
  });

  it("fades the wash out with motion", () => {
    const motion = mediaBlocks(terminalCss, /\(prefers-reduced-motion: no-preference\)/);
    expect(rulesFor(motion, ".terminal-bell-flash::after")).toContain(
      "animation: terminal-bell-flash"
    );
    expect(terminalCss).toMatch(
      /@keyframes terminal-bell-flash \{ to \{ background-color: transparent; \} \}/
    );
  });

  it("drops the wash in forced colours rather than drawing a Highlight outline", () => {
    const forced = rulesFor(
      mediaBlocks(terminalCss, /\(forced-colors: active\)/),
      ".terminal-bell-flash::after"
    );
    expect(forced).toContain("content: none");
    expect(forced).not.toMatch(/outline|Highlight|border/);
  });

  it("shows the corner chip only under reduced motion and in forced colours", () => {
    expect(rulesFor(chipCss, ".terminal-bell-chip")).toContain("display: none");
    // Separate blocks: the Reduce motion setting's build rewrite skips query lists.
    expect(chipCss).not.toMatch(/@media[^{]*prefers-reduced-motion[^{]*,/);
    for (const query of [/\(prefers-reduced-motion: reduce\)/, /\(forced-colors: active\)/]) {
      expect(rulesFor(mediaBlocks(chipCss, query), ".terminal-bell-chip"), String(query)).toContain(
        "display: inline-flex"
      );
    }
  });
});

describe("the toolbar's Broadcasting chip is broadcast orange (#9459)", () => {
  it("uses --broadcast-accent, at rest and on hover", () => {
    for (const sel of [
      ".ui-btn.terminal-view__state-chip--broadcast",
      ".ui-btn.terminal-view__state-chip--broadcast:hover",
    ]) {
      const rules = rulesFor(viewCss, sel);
      expect(rules, sel).toContain("color: var(--broadcast-accent)");
      expect(rules, sel).not.toContain("--text-accent");
    }
  });

  it("no longer shares the run chip's colour", () => {
    const run = rulesFor(viewCss, ".ui-btn.terminal-view__state-chip--run");
    expect(run).toContain("color: var(--text-accent)");
    expect(run).not.toContain("--broadcast-accent");
  });
});
