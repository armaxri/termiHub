/**
 * Form polish from the 2026-12-07 product run (#6732), pinned on the stylesheets:
 *
 * - A focused field in error shows one ring: the error ring replaces the blue
 *   focus ring (no red border inside a blue ring).
 * - A toggle row in the connection editor is capped, so "Save credentials" and
 *   its switch stay together in a wide editor.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const m = new RegExp(`(?:^|[\\n}])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[1] ?? "";
}

describe("a focused field in error shows one ring (#6732)", () => {
  it("defines --shadow-focus-error as the focus ring's shape in the error colour", () => {
    const variables = read("styles/variables.css");
    const m = /--shadow-focus-error:\s*([^;]+);/.exec(variables);
    expect(m?.[1]).toContain("var(--color-error)");
    expect(m?.[1]).not.toContain("--focus-border");
    // Same shape as the focus ring: a --bg-primary gap, then a solid ring.
    expect(m?.[1]).toContain("var(--bg-primary)");
  });

  it("is thicker in the high-contrast themes, like the focus ring", () => {
    const hc = read("styles/high-contrast.css");
    expect(hc).toMatch(/--shadow-focus-error:[^;]*5px var\(--color-error\)/);
  });

  it.each([
    ["components/ui/ui.css", ".ui-input--error:focus"],
    ["components/ui/ui.css", ".ui-textarea--error:focus"],
    [
      "styles/settings-form.css",
      `.settings-form__field input.settings-form__input--error:focus,
.settings-form__field select.settings-form__input--error:focus`,
    ],
  ])("%s %s draws the error ring, not the blue focus ring", (file, selector) => {
    const body = ruleBody(read(file), selector);
    expect(body).toMatch(/border-color:\s*var\(--color-error\)/);
    expect(body).toMatch(/box-shadow:\s*var\(--shadow-focus-error\)/);
    expect(body).not.toMatch(/var\(--shadow-focus\)/);
  });
});

describe("the connection editor's toggle rows stay near their labels (#6732)", () => {
  it("caps an inline (toggle) row with a token", () => {
    const body = ruleBody(
      read("components/ConnectionEditor/ConnectionEditor.css"),
      ".connection-editor__content .settings-form__field--inline"
    );
    expect(body).toMatch(/max-width:\s*var\(--form-toggle-row-max-width\)/);
  });

  it("keeps the cap well under the form width", () => {
    const variables = read("styles/variables.css");
    const px = (token: string) =>
      Number(new RegExp(`${token}:\\s*(\\d+)px;`).exec(variables)?.[1] ?? NaN);
    expect(px("--form-toggle-row-max-width")).toBeLessThan(px("--form-max-width"));
    expect(px("--form-toggle-row-max-width")).toBeGreaterThanOrEqual(320);
  });
});
