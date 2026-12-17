/**
 * Box-shadow focus rings follow the input modality too (#7506).
 *
 * #7498 hides the `outline` ring on non-text controls while the last input was
 * a pointer (`:root[data-input-modality="pointer"]`, see
 * services/inputModality.ts). Several controls draw their ring with
 * `box-shadow` instead (the Select trigger, the modal and toast close buttons,
 * the search clear button, chips, and many app controls), so a mouse click
 * still left a ring on them.
 *
 * The shared mechanism: every box-shadow ring comes from a focus-ring token
 * (`--shadow-focus`, `--shadow-focus-error`, `--shadow-focus-inset`), and the
 * pointer-modality rule in global.css sets those tokens to `none` on the
 * focused non-text control. Text fields keep their ring, and the next key press
 * brings every ring back.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

const STYLES_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(STYLES_DIR, "..");

const FOCUS_RING_TOKENS = ["--shadow-focus", "--shadow-focus-error", "--shadow-focus-inset"];

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

interface Rule {
  file: string;
  selector: string;
  body: string;
}

/** Innermost `selector { body }` rules, comments stripped. */
function rules(file: string): Rule[] {
  const css = stripComments(read(file));
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    // POSIX separators, so the keys below match on Windows too (#7521).
    file: relative(SRC_DIR, file).split(sep).join("/"),
    selector: m[1].replace(/\s+/g, " ").trim(),
    body: m[2],
  }));
}

function boxShadow(body: string): string | null {
  const m = body.match(/(?:^|;|\s)box-shadow\s*:\s*([^;]+)/);
  return m ? m[1].replace(/\s+/g, " ").trim() : null;
}

const pointerRule = rules(join(STYLES_DIR, "global.css")).find(
  (r) =>
    r.selector.includes(':root[data-input-modality="pointer"]') &&
    r.selector.includes(":focus-visible")
);

describe("the pointer-modality rule neutralizes the box-shadow ring tokens (#7506)", () => {
  it("exists", () => {
    expect(pointerRule).toBeDefined();
  });

  it.each(FOCUS_RING_TOKENS)("sets %s to none on the focused control", (token) => {
    expect(pointerRule!.body).toMatch(new RegExp(`${token}\\s*:\\s*none\\s*(;|$)`));
  });

  it("still leaves text fields out, so they keep their ring on pointer focus", () => {
    expect(pointerRule!.selector).toMatch(/:not\([^)]*input[^)]*textarea[^)]*\)/);
  });
});

describe("--shadow-focus-inset is a token built from the focus-ring tokens (#7506)", () => {
  const variables = stripComments(read(join(STYLES_DIR, "variables.css")));
  const value = variables.match(/--shadow-focus-inset\s*:\s*([^;]+);/)?.[1];

  it("is defined", () => {
    expect(value).toBeDefined();
  });

  it("draws an inset ring in --focus-border at --focus-ring-width", () => {
    expect(value).toMatch(/^inset\b/);
    expect(value).toContain("var(--focus-ring-width)");
    expect(value).toContain("var(--focus-border)");
  });
});

/**
 * A ring that stays on by design: the remote-desktop canvas shows the same
 * inset ring while it captures the keyboard (`--captured`), a state cue, not
 * a focus ring (#4328).
 */
const ALLOWED_LITERAL_RINGS = new Set([
  "components/RemoteDesktop/RemoteDesktopTab.css | .rd-canvas__surface--captured, .rd-canvas__surface:focus-visible",
]);

describe("every :focus-visible box-shadow ring comes from a focus-ring token (#7506)", () => {
  const focusVisibleShadows = cssFiles(SRC_DIR)
    .flatMap(rules)
    .filter((r) => r.selector.includes(":focus-visible"))
    .map((r) => ({ ...r, shadow: boxShadow(r.body) }))
    .filter((r): r is Rule & { shadow: string } => r.shadow !== null);

  it("finds the box-shadow rings to check", () => {
    expect(focusVisibleShadows.length).toBeGreaterThan(10);
  });

  it("draws no ring from --focus-border directly, so the pointer rule can hide it", () => {
    const literal = focusVisibleShadows
      .filter((r) => r.shadow.includes("--focus-border"))
      .map((r) => `${r.file} | ${r.selector}`)
      .filter((key) => !ALLOWED_LITERAL_RINGS.has(key));
    expect(literal).toEqual([]);
  });

  // The primitives in app/src/components/ui/ that draw a box-shadow ring.
  it.each([
    ["components/ui/ui.css", ".ui-select__trigger:focus-visible"],
    ["components/ui/ui.css", ".ui-modal__close:focus-visible"],
    ["components/ui/ui.css", ".ui-search-input__clear:focus-visible"],
    ["components/ui/ui.css", ".ui-chip:focus-visible"],
    ["components/ui/Toast/toast.css", ".th-toast [data-close-button]:focus-visible"],
    ["components/ui/Toast/toast.css", ".th-toast [data-button]:focus-visible"],
  ])("%s %s rings with a token the pointer rule hides", (file, selector) => {
    const rule = focusVisibleShadows.find((r) => r.file === file && r.selector === selector);
    expect(rule).toBeDefined();
    const token = rule!.shadow.match(/^var\((--[\w-]+)\)$/)?.[1];
    expect(FOCUS_RING_TOKENS).toContain(token);
  });

  it("keeps the inset rings on the inset token", () => {
    // The Transfer panes' list no longer takes focus: its rows do, with the
    // one row ring (#7911).
    for (const selector of [".file-browser__crumb:focus-visible"]) {
      const rule = focusVisibleShadows.find((r) => r.selector === selector);
      expect(rule?.shadow).toBe("var(--shadow-focus-inset)");
    }
  });
});
