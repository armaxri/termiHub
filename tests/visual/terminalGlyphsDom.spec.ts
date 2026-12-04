/**
 * The terminal paints `-` as a hyphen and `:` at full weight (#6380).
 *
 * The old default face, MesloLGS (Apple's Menlo design), draws its hyphen
 * across 86 % of the glyph advance, and xterm floors the cell to whole device
 * pixels. At 1x and 1.5x that stroke fills the cell and runs into the digits
 * beside it, so `2026-12-04` read `2026–12–04`; on Windows its colon dots were
 * also hinted down to 2x1 pixels, lighter than a single period.
 *
 * The check paints a log line with the default font settings at 1x and 1.5x,
 * screenshots the row and grades its ink (tests/visual/glyphGeometry.ts): the
 * hyphen ink must stay under 60 % of its cell without touching a neighbour,
 * and each colon must carry at least one period's ink. This file grades the
 * DOM renderer; terminalGlyphs.spec.ts the WebGL one.
 * The real WebView2 / WKWebView / WebKitGTK grade of the same line is
 * tests/system/tests/test_terminal_glyph_geometry.py.
 */

import { test } from "@playwright/test";

import { gradeSample } from "./glyphSample";

// The DOM renderer: no WebGL in this browser (#5065 does the same).
test.use({ launchOptions: { args: ["--disable-webgl", "--disable-webgl2"] } });

for (const dpr of [1, 1.5]) {
  test.describe(`${dpr}x`, () => {
    test.use({ deviceScaleFactor: dpr });
    test(`#6380: '-' is a hyphen and ':' is full weight (dom, ${dpr}x)`, async ({ page }, info) => {
      await gradeSample(page, info, "dom", dpr);
    });
  });
}
