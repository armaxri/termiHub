/**
 * #8454: an unbound shortcut row looks like every other row. "Not set" is
 * muted but upright (no italic, which its Change link used to inherit), and
 * the binding button is as tall as the row's sm buttons, so a row without a
 * Clear button keeps the same height.
 *
 * jsdom computes no layout or cascade, so the stylesheet is read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("app/src/components/Settings/KeyboardSettings.css", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ");

/** Declarations of the rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  const open = at + selector.length + 2;
  return css.slice(open, css.indexOf("}", open));
}

describe("unbound shortcut rows (#8454)", () => {
  it("never italicises any part of the keyboard table", () => {
    expect(css).not.toMatch(/font-style:\s*italic/);
  });

  it("mutes only the unbound text, through the shared UnsetShortcut (#8538)", () => {
    const shared = readFileSync("app/src/components/KeyboardShortcuts/UnsetShortcut.css", "utf8");
    expect(shared).toMatch(/\.unset-shortcut \{[^}]*color: var\(--text-secondary\)/);
    expect(shared).not.toMatch(/font-style:\s*italic/);
    // The page does not restyle it, so both surfaces look the same.
    expect(css).not.toContain("unset-shortcut");
    expect(css).not.toMatch(/binding-btn--unbound \.keyboard-settings__binding-keys/);
  });

  it("makes the binding button as tall as the row's sm buttons", () => {
    expect(rule(".ui-btn.keyboard-settings__binding-btn")).toContain(
      "min-height: var(--control-height-md)"
    );
  });
});
