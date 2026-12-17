/**
 * A connected agent's "+" and "…" showed only on hover, though they are its
 * main actions (#7548). At rest they are muted, never transparent or hidden,
 * and brighten on hover or focus. The "+" alone has since joined the shared
 * row-action reveal (#8042, ui/row.css), and a narrow row gives its room to
 * the agent's name at rest. jsdom does not paint, so the stylesheet contract
 * is checked.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "ConnectionList.css"),
  "utf8"
).replace(/\/\*[\s\S]*?\*\//gu, "");

/** Every rule body whose selector names the muted actions. */
function mutedRules(): string[] {
  return [...css.matchAll(/([^{}]*)\{([^}]*)\}/gu)]
    .filter(([, selector]) => selector.includes("connection-list__group-actions--muted"))
    .map(([, selector, body]) => `${selector.trim()} {${body}}`);
}

describe("a connected agent's + and … (#7548)", () => {
  it("are muted at rest", () => {
    const rest = css.match(
      /\.connection-list__group-header--agent \.connection-list__group-actions--muted \.ui-btn\s*\{([^}]*)\}/u
    )?.[1];
    expect(rest).toMatch(/color:\s*var\(--text-muted\)/u);
  });

  it("brighten on hover and keyboard focus", () => {
    const rules = mutedRules().join("\n");
    expect(rules).toMatch(/:hover \.connection-list__group-actions--muted/u);
    expect(rules).toMatch(/:focus-within \.connection-list__group-actions--muted/u);
  });

  it("are never hidden at rest", () => {
    for (const rule of mutedRules()) {
      expect(rule).not.toMatch(/opacity:\s*0\b/u);
      expect(rule).not.toMatch(/pointer-events:\s*none/u);
      expect(rule).not.toMatch(/visibility:\s*hidden/u);
    }
    expect(css).not.toContain("connection-list__group-actions--reveal");
  });
});

describe("a connected agent's + in a narrow row (#8042)", () => {
  it("gives its room to the name at rest, never while hovered or focused", () => {
    const narrow = css.match(
      /@container agent-row \(max-width: 299px\)\s*\{\s*([^{}]*)\{([^}]*)\}/u
    );
    expect(narrow?.[1]).toMatch(
      /\.connection-list__group-header--agent:not\(:hover, :focus-within\) \.connection-list__group-new/u
    );
    expect(narrow?.[2]).toMatch(/display:\s*none/u);
  });
});
