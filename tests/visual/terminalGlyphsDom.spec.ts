/**
 * The terminal paints `-` as a hyphen and `:` at full weight (#6380).
 *
 * Two causes made `2026-12-04` read `2026–12–04` with faint colons:
 *
 * - the old default face, MesloLGS (Apple's Menlo design), draws its hyphen
 *   across 86 % of the advance; in xterm's cell, floored to whole device
 *   pixels, it filled the cell at 1x and 1.5x and ran into its neighbours;
 * - the WebGL renderer kept glyphs it rasterised before the web font loaded
 *   (the first output) in its texture atlas, drawn with a fallback face.
 *
 * The check paints a log line with the default font settings and grades the
 * row's ink (tests/visual/glyphGeometry.ts): the hyphen ink must stay under
 * 60 % of its cell without touching a neighbour, and each colon must carry at
 * least one period's ink. The same line is graded in the real WebView2 /
 * WKWebView / WebKitGTK by tests/system/tests/test_terminal_glyph_geometry.py.
 *
 * This file grades the DOM renderer at 1x and 1.5x; terminalGlyphs.spec.ts
 * the WebGL one.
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
