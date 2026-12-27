import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * An element shown and hidden with the `hidden` attribute must actually hide
 * (#8293). The UA rule `[hidden] { display: none }` has the lowest
 * specificity, so any class rule that sets `display` on that element wins and
 * keeps it on screen: "More about <choice>" looked dead because
 * `.settings-form__choice-more { display: block }` kept its lines open.
 *
 * For every class on a JSX element with a `hidden` attribute, a rule that sets
 * a `display` other than `none` on it must either be scoped to
 * `:not([hidden])` or be paired with a `.class[hidden] { display: none }` rule.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "types") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, ext, out);
    else if (name.endsWith(ext) && !name.includes(".test.")) out.push(path);
  }
  return out;
}

/**
 * Block comments and whole-line `//` comments, dropped before the scan: prose
 * such as "inside a tree it is hidden" at a line end read as an attribute,
 * with a `<prefix>` in an earlier doc comment taken for its tag.
 */
function withoutComments(tsx: string): string {
  return tsx.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^[ \t]*\/\/[^\n]*$/gm, "");
}

/** Classes named literally on JSX elements that carry a `hidden` attribute. */
function hiddenToggledClasses(source: string): string[] {
  const tsx = withoutComments(source);
  const classes: string[] = [];
  const attr = /(?<=\s)hidden(?=\{|=\{|[ \t]*(?:\n|\/?>))/g;
  for (let m = attr.exec(tsx); m; m = attr.exec(tsx)) {
    // The tag this attribute sits in: back to its `<Name`, on to its end.
    const start = tsx.lastIndexOf("<", m.index);
    if (start < 0 || !/^<[A-Za-z]/.test(tsx.slice(start, start + 2))) continue;
    const rest = tsx.slice(start);
    const end = rest.search(/\n\s*\/?>|\/>|>\s*\n/);
    const tag = end < 0 ? rest.slice(0, 400) : rest.slice(0, end);
    // A `hidden` outside that tag (a variable, a prop of another element).
    if (m.index >= start + tag.length) continue;
    const literal =
      /className="([^"]+)"/.exec(tag) ?? /className=\{`([^`$]+)/.exec(tag) ?? undefined;
    if (literal) classes.push(...literal[1].split(/\s+/).filter(Boolean));
  }
  return classes;
}

interface CssRule {
  selectors: string[];
  body: string;
}

function cssRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(noComments); m; m = rule.exec(noComments)) {
    rules.push({ selectors: m[1].split(",").map((s) => s.trim()), body: m[2] });
  }
  return rules;
}

/** The last compound selector, the one the rule's declarations land on. */
function subject(selector: string): string {
  const parts = selector.split(/\s*[\s>+~]\s*/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function namesClass(compound: string, cls: string): boolean {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\.${escaped}(?![-\\w])`).test(compound);
}

function displayValue(body: string): string | null {
  const m = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(body);
  return m ? m[1].trim() : null;
}

/** Rules that show a hidden-toggled element despite its `hidden` attribute. */
function hiddenDisplayViolations(classes: Iterable<string>, rules: CssRule[]): string[] {
  const violations: string[] = [];
  for (const cls of new Set(classes)) {
    const hasHiddenOverride = rules.some(
      (r) =>
        displayValue(r.body)?.startsWith("none") &&
        r.selectors.some((s) => namesClass(subject(s), cls) && subject(s).includes("[hidden]"))
    );
    if (hasHiddenOverride) continue;
    for (const r of rules) {
      const display = displayValue(r.body);
      if (!display || display.startsWith("none")) continue;
      for (const s of r.selectors) {
        const last = subject(s);
        if (namesClass(last, cls) && !last.includes(":not([hidden])")) {
          violations.push(`${s} { display: ${display} } hides nothing while [hidden]`);
        }
      }
    }
  }
  return violations;
}

describe("elements toggled with the hidden attribute hide (#8293)", () => {
  it("finds the class of every hidden-toggled element in the source", () => {
    const classes = walk(SRC_DIR, ".tsx").flatMap((f) =>
      hiddenToggledClasses(readFileSync(f, "utf8"))
    );
    expect(classes).toContain("settings-form__choice-more");
    expect(classes).toContain("settings-panel__category-content");
  });

  it("no class rule's display overrides the hidden attribute", () => {
    const classes = walk(SRC_DIR, ".tsx").flatMap((f) =>
      hiddenToggledClasses(readFileSync(f, "utf8"))
    );
    const rules = walk(SRC_DIR, ".css").flatMap((f) => cssRules(readFileSync(f, "utf8")));
    expect(hiddenDisplayViolations(classes, rules)).toEqual([]);
  });

  it("catches a display rule without a [hidden] override (the #8293 shape)", () => {
    const classes = hiddenToggledClasses(`<span className="more" hidden={!open}>{lines}</span>`);
    expect(classes).toEqual(["more"]);
    const bad = cssRules(".more { display: block; }");
    expect(hiddenDisplayViolations(classes, bad)).toHaveLength(1);
    const fixed = cssRules(".more { display: block; } .more[hidden] { display: none; }");
    expect(hiddenDisplayViolations(classes, fixed)).toEqual([]);
    const scoped = cssRules(".more:not([hidden]) { display: block; }");
    expect(hiddenDisplayViolations(classes, scoped)).toEqual([]);
  });

  it("does not read the word hidden in a comment as the attribute", () => {
    const tsx = [
      "/** Its test ids are `<prefix>-count`. */",
      "/**",
      " * Inside a tree the line is hidden",
      " * from assistive tech.",
      " */",
      "// A comment line that ends in hidden",
      'const line = <div className="count-line">{count}</div>;',
    ].join("\n");
    expect(hiddenToggledClasses(tsx)).toEqual([]);
  });
});
