/**
 * #6697: the failed-command mark differs from the success mark by shape, not
 * colour alone (WCAG 1.4.1), in all six built-in themes.
 *
 * Each test prints two finished commands through OSC 133 (`false`, then
 * `true`), reads the two gutter marks the browser resolved, and grades the
 * failure mark's pixels: its column must break into a stem and a dot (an
 * exclamation mark) while the success bar stays one solid run. The grade reads
 * luminance only, so it is what a viewer without colour vision sees.
 *
 * The shots land in `test-results/screens/command-marks/` with `index.json`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { RowPixels } from "./glyphGeometry";
import { decodePng } from "./glyphSample";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "command-marks");
const THEMES = [
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
] as const;
const SITUATION =
  "One command failed and the next one succeeded: which is which, without telling red from green?";

const ESC = "\x1b";
const BEL = "\x07";
const osc = (body: string) => `${ESC}]133;${body}${BEL}`;
const PROMPT = "ana@build:~$ ";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Print `text` in the terminal, as its session would. */
async function print(page: Page, text: string): Promise<void> {
  await page.evaluate(
    async ([id, data]) => {
      await window.__visual.emit("terminal-output", { session_id: id, data: btoa(data) });
    },
    [VISUAL_SESSION_ID, text]
  );
  await settle(page);
}

/** One finished command, the way a shell with the hook reports it. */
function command(line: string, exitCode: number): string {
  return `${osc("A")}${PROMPT}${osc("B")}${line}\r\n${osc("C")}${osc(`D;${exitCode}`)}`;
}

/** `rgb(r, g, b)` / `rgba(...)` as numbers. */
function channels(css: string): [number, number, number] {
  const [r, g, b] = (css.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  return [r, g, b];
}

/**
 * Runs of the mark's own colour down one column of its capture (`at` is the
 * column's share of the width). A solid bar is one run; an exclamation mark is
 * two (a stem and a dot) in every column, where the old "[" notch kept a solid
 * left spine.
 */
function inkRuns(pixels: RowPixels, paint: [number, number, number], at: number): number {
  const x = Math.min(pixels.width - 1, Math.floor(pixels.width * at));
  let runs = 0;
  let inside = false;
  for (let y = 0; y < pixels.height; y++) {
    const i = (y * pixels.width + x) * 4;
    const d =
      Math.abs(pixels.data[i] - paint[0]) +
      Math.abs(pixels.data[i + 1] - paint[1]) +
      Math.abs(pixels.data[i + 2] - paint[2]);
    const ink = d < 90;
    if (ink && !inside) runs++;
    inside = ink;
  }
  return runs;
}

// 1x: headless Chromium's WebGL terminal paints no text at other ratios (see
// terminalGlyphs.spec.ts), and the capture should show the prompts.
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "terminal--command-marks",
          situation: SITUATION,
          screenshots: THEMES.map((theme) => `terminal--command-marks--${theme}.png`),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const theme of THEMES) {
  test(`#6697: failure and success marks differ by shape (${theme})`, async ({ page }) => {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { terminal: true };
    });
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    if ((await page.locator("[data-testid^='tab-close-']").count()) === 0) {
      await page.locator("[data-testid=terminal-view-new-terminal]").click();
    }
    await page.locator(".xterm").last().waitFor();

    await print(page, `${command("false", 1)}${command("true", 0)}${osc("A")}${PROMPT}`);
    const failure = page.locator(".terminal-command-mark--failure");
    const success = page.locator(".terminal-command-mark--success");
    await expect(failure).toHaveCount(1);
    await expect(success).toHaveCount(1);
    await expect(failure).toHaveAttribute("title", /exit code 1/);
    await page.mouse.move(1278, 400);
    await settle(page);

    await page.screenshot({ path: join(DIR, `terminal--command-marks--${theme}.png`) });
    for (const [mark, runs] of [
      [failure, 2],
      [success, 1],
    ] as const) {
      const box = (await mark.boundingBox())!;
      const paint = channels(await mark.evaluate((el) => getComputedStyle(el).backgroundColor));
      const png = await page.screenshot({ clip: box, animations: "disabled" });
      const pixels = await decodePng(page, png);
      // Left and right of the bar: the shape must hold across its whole width.
      for (const at of [0.25, 0.75]) {
        expect(inkRuns(pixels, paint, at), `${theme}: ink runs at ${at}`).toBe(runs);
      }
    }
  });
}
