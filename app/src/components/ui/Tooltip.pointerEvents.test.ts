/**
 * #6711: tooltips share Radix's layer stack with menus and dialogs, so a
 * tooltip that opens over an open menu is the top layer and Radix styles it
 * `pointer-events: auto`. It then covered the menu item under it and took its
 * click (the automations "New" menu in the visual gallery hung on this). The
 * tooltip skin must stay click-through, overriding Radix's inline style.
 * jsdom does no hit testing, so this pins the CSS contract at the source level.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("ui/Tooltip: never takes a click (#6711)", () => {
  it("styles tooltip content pointer-events: none, over Radix's inline style", () => {
    const rule = /\.ui-tooltip__content\s*\{([^}]*)\}/.exec(code);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/pointer-events:\s*none\s*!important/);
  });
});
