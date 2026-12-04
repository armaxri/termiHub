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
 * This file grades the WebGL renderer, at 1x only: headless Chromium's
 * emulated device scale factor reports the device-pixel-content-box in CSS
 * pixels, so xterm's WebGL canvas stays at its CSS size and paints nothing
 * visible at any other ratio. The system lane grades WebGL at 1.5x and 2x;
 * terminalGlyphsDom.spec.ts grades the DOM renderer at 1x and 1.5x.
 */

import { test } from "@playwright/test";

import { gradeSample } from "./glyphSample";

test.use({ deviceScaleFactor: 1 });

test("#6380: '-' is a hyphen and ':' is full weight (webgl, 1x)", async ({ page }, info) => {
  await gradeSample(page, info, "webgl", 1);
});
