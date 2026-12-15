import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * Controls a pointer must reach (#6260), pinned as CSS because jsdom has no
 * layout to click through.
 *
 * - A sideways-scrolling strip of controls (the tab bar) draws no scrollbar
 *   (#6694). WebKitGTK's overlay bar for the standard `scrollbar-width` has a
 *   21 px hit area over the lower part of the 34 px tabs, so a click on a
 *   tab's close button scrolled the strip; a bar in the layout sat over the
 *   tabs' bottom edge at narrow widths.
 * - A dialog's actions wrap instead of overflowing: in one row, Cancel was
 *   pushed past the dialog's left edge, under its overlay.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The declarations of the first rule whose selector list is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(stripComments(css));
  expect(match, `${selector} rule should exist`).not.toBeNull();
  return (match as RegExpExecArray)[1];
}

function read(relative: string): string {
  return readFileSync(join(SRC_DIR, relative), "utf8");
}

describe("clickable controls under a scrollbar or a dialog edge (#6260)", () => {
  it("hides the scrollbar of a strip of controls, in both engines (#6694)", () => {
    const css = read("styles/global.css");
    expect(ruleBody(css, ".scrollbar-hidden")).toMatch(/scrollbar-width:\s*none/);
    expect(ruleBody(css, ".scrollbar-hidden::-webkit-scrollbar")).toMatch(/display:\s*none/);
  });

  it("keeps a sized ::-webkit-scrollbar for that bar to use", () => {
    const body = ruleBody(read("styles/global.css"), "::-webkit-scrollbar");
    expect(body).toMatch(/height:\s*var\(--scrollbar-width\)/);
  });

  it("wraps a dialog's actions instead of pushing them past its edge", () => {
    const body = ruleBody(read("components/ui/ui.css"), ".ui-modal__foot");
    expect(body).toMatch(/flex-wrap:\s*wrap/);
  });
});
