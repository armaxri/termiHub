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
 * #6794: a failure followed by its successful retry used to touch, so the
 * failure's dot ran into the success bar and the pair read as one notched bar
 * without colour. A second test prints fail, success, fail on three adjacent
 * rows and grades a greyscale copy: there must be a gap between every pair of
 * marks, and the failure's thin stem must leave the bar's edge columns empty,
 * where the success bar fills them.
 *
 * #10231 / #10233: the mark's menu offers Go to previous / next command with
 * their keys, and a capture shows the terminal right after Go to previous
 * command: the landed prompt at the top of the viewport, its row highlighted.
 *
 * The shots land in `test-results/screens/command-marks/` with `index.json`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { RowPixels } from "./glyphGeometry";
import { decodePng } from "./glyphSample";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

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
const MENU_SITUATION =
  "A command failed: which command was it, what did it return, how do I copy its output, and how do I get to the command before or after it?";
const MENU_THEMES = ["light", "dark"] as const;
const JUMP_SITUATION =
  "I pressed Go to previous command a few times: which command did I land on, and can I see where it starts?";
const JUMP_THEMES = ["dark", "light"] as const;
const JUMP_VIEWPORTS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;
const jumpShot = (viewport: { width: number; height: number }, theme: string) =>
  `terminal--command-jump--${viewport.width}x${viewport.height}--${theme}.png`;
const ADJACENT_SITUATION =
  "Three commands in a row failed, succeeded and failed: are they three separate marks, and which failed, in greyscale?";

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

/** The visual harness with one terminal open, in `theme`. */
async function openTerminal(page: Page, theme: string): Promise<void> {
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
}

/** Rec. 709 luma of one pixel: what a greyscale copy of the capture shows. */
function luma(pixels: RowPixels, x: number, y: number): number {
  const i = (y * pixels.width + x) * 4;
  return 0.2126 * pixels.data[i] + 0.7152 * pixels.data[i + 1] + 0.0722 * pixels.data[i + 2];
}

/**
 * Greyscale ink down column `x`: true where the pixel's luma stands out from
 * the terminal background's (`bg`). Every mark colour reaches 3:1 on the
 * background, so its luma differs by far more than the threshold.
 */
function greyInk(pixels: RowPixels, x: number, bg: number): boolean[] {
  const column: boolean[] = [];
  for (let y = 0; y < pixels.height; y++) column.push(Math.abs(luma(pixels, x, y) - bg) > 24);
  return column;
}

/** [start, end) of each inked run in a column. */
function runs(column: boolean[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let y = 0; y < column.length; y++) {
    if (column[y] && (y === 0 || !column[y - 1])) found.push([y, y + 1]);
    else if (column[y]) found[found.length - 1][1] = y + 1;
  }
  return found;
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
        {
          name: "terminal--command-mark-menu",
          situation: MENU_SITUATION,
          screenshots: MENU_THEMES.map((theme) => `terminal--command-mark-menu--${theme}.png`),
        },
        {
          name: "terminal--command-jump",
          situation: JUMP_SITUATION,
          screenshots: JUMP_VIEWPORTS.flatMap((viewport) =>
            JUMP_THEMES.map((theme) => jumpShot(viewport, theme))
          ),
        },
        {
          name: "terminal--command-marks-adjacent",
          situation: ADJACENT_SITUATION,
          screenshots: THEMES.flatMap((theme) => [
            `terminal--command-marks-adjacent--${theme}.png`,
            `terminal--command-marks-adjacent--${theme}--greyscale.png`,
          ]),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const theme of THEMES) {
  test(`#6697: failure and success marks differ by shape (${theme})`, async ({ page }) => {
    await openTerminal(page, theme);
    await print(page, `${command("false", 1)}${command("true", 0)}${osc("A")}${PROMPT}`);
    const failure = page.locator(".terminal-command-mark--failure");
    const success = page.locator(".terminal-command-mark--success");
    await expect(failure).toHaveCount(1);
    await expect(success).toHaveCount(1);
    await expect(failure).toHaveAttribute("aria-label", /exit code 1/);
    await parkPointer(page);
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
      // #6794: the bar's edge column. The failure's stem is narrower than its
      // dot, so the edge holds only the dot; the success bar fills it.
      expect(inkRuns(pixels, paint, 0), `${theme}: ink runs at the edge`).toBe(1);
    }
  });
}

for (const theme of THEMES) {
  test(`#6794: adjacent fail, success, fail marks stay separate in greyscale (${theme})`, async ({
    page,
  }) => {
    await openTerminal(page, theme);
    await print(
      page,
      `${command("false", 1)}${command("true", 0)}${command("false", 2)}${osc("A")}${PROMPT}`
    );
    const marks = page.locator(".terminal-command-mark");
    await expect(marks).toHaveCount(3);
    await expect(page.locator(".terminal-command-mark--failure")).toHaveCount(2);
    await parkPointer(page);
    await settle(page);

    // The three marks sit on three adjacent rows: each one's box ends where
    // the next one's begins, so any gap between them is the marks' own.
    const boxes = await Promise.all(
      [0, 1, 2].map(async (n) => (await marks.nth(n).boundingBox())!)
    );
    for (const n of [1, 2]) {
      expect(Math.abs(boxes[n].y - (boxes[n - 1].y + boxes[n - 1].height))).toBeLessThan(1);
    }

    await page.screenshot({ path: join(DIR, `terminal--command-marks-adjacent--${theme}.png`) });
    const clip = {
      x: boxes[0].x,
      y: boxes[0].y,
      width: boxes[0].width,
      height: boxes[2].y + boxes[2].height - boxes[0].y,
    };
    await page.addStyleTag({ content: "html { filter: grayscale(1); }" });
    await settle(page);
    await page.screenshot({
      path: join(DIR, `terminal--command-marks-adjacent--${theme}--greyscale.png`),
    });
    const pixels = await decodePng(page, await page.screenshot({ clip, animations: "disabled" }));
    const bg = await page.evaluate(() => {
      const [r, g, b] = getComputedStyle(document.documentElement)
        .getPropertyValue("--terminal-bg")
        .trim()
        .replace("#", "")
        .match(/../g)!
        .map((h) => parseInt(h, 16));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });

    // The middle column: fail (stem, dot), success (bar), fail (stem, dot).
    const middle = runs(greyInk(pixels, Math.floor(pixels.width / 2), bg));
    expect(middle, `${theme}: five separate pieces down the middle`).toHaveLength(5);
    // Every gap, between the pieces of a mark and between two marks, is at
    // least 3px: two 2px row gaps meet at a row edge (less a pixel of
    // antialiasing on a fractional row), the "!" break is 3px.
    for (let n = 1; n < middle.length; n++) {
      expect(middle[n][0] - middle[n - 1][1], `${theme}: gap ${n}`).toBeGreaterThanOrEqual(3);
    }
    // Neither the clip's first nor its last pixel row is inked: the marks stop
    // short of the outer row edges too.
    expect(middle[0][0]).toBeGreaterThan(0);
    expect(middle[4][1]).toBeLessThan(pixels.height);

    // The edge column tells the marks apart without colour: a failure leaves
    // its thin stem's row empty there, so only the dots remain (two runs); the
    // success bar fills it (one run between them).
    const edge = runs(greyInk(pixels, 0, bg));
    expect(edge, `${theme}: dot, bar, dot at the edge`).toHaveLength(3);
    const [dot, bar] = [edge[0][1] - edge[0][0], edge[1][1] - edge[1][0]];
    expect(bar, `${theme}: the success bar is far taller than a dot`).toBeGreaterThan(dot * 1.5);
  });
}

for (const theme of MENU_THEMES) {
  test(`#9862: a click on a mark opens that command's menu (${theme})`, async ({ page }) => {
    await openTerminal(page, theme);
    const output = (line: string, text: string, exitCode: number) =>
      `${osc("A")}${PROMPT}${osc("B")}${line}\r\n${osc("C")}${text}${osc(`D;${exitCode}`)}`;
    await print(
      page,
      `${output("ls build", "app.js\r\napp.css\r\n", 0)}` +
        `${output("grep TODO app.js", "grep: app.js: No such file\r\n", 2)}` +
        `${osc("A")}${PROMPT}`
    );
    const failure = page.locator(".terminal-command-mark--failure");
    await expect(failure).toHaveCount(1);
    await expect(failure).toHaveAttribute("role", "button");
    await failure.click();
    const menu = page.locator("[data-testid=command-mark-menu]");
    await expect(menu).toBeVisible();
    await expect(page.locator("[data-testid=command-mark-menu-copy-output]")).toBeVisible();
    await expect(page.locator("[data-testid=command-mark-menu-select-output]")).toBeVisible();
    await expect(page.locator("[data-testid=command-mark-menu-copy-command]")).toBeVisible();
    // #10231: the command before and after, with their keys; the last command
    // has none after it, so Next is off and says so.
    const previous = page.locator("[data-testid=command-mark-menu-previous-command]");
    const next = page.locator("[data-testid=command-mark-menu-next-command]");
    await expect(previous).toContainText("Go to previous command");
    await expect(previous).not.toHaveAttribute("aria-disabled", "true");
    await expect(next).toContainText("Go to next command");
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await expect(next).toContainText("No command after this one");
    await expect(page.locator("[data-testid=command-mark-menu-outcome]")).toHaveText(
      /^Exit code 2/
    );
    await settle(page);
    await page.screenshot({ path: join(DIR, `terminal--command-mark-menu--${theme}.png`) });

    // Escape closes it and leaves the terminal as it was.
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });
}

for (const viewport of JUMP_VIEWPORTS) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    for (const theme of JUMP_THEMES) {
      test(`#10233: the terminal after Go to previous command (${theme})`, async ({ page }) => {
        await openTerminal(page, theme);
        const output = (n: number) =>
          `${osc("A")}${PROMPT}${osc("B")}make step-${n}\r\n${osc("C")}` +
          `building step ${n}\r\nstep ${n} done\r\n${osc(`D;${n === 16 ? 2 : 0}`)}`;
        let text = "";
        for (let n = 1; n <= 30; n++) text += output(n);
        await print(page, `${text}${osc("A")}${PROMPT}`);
        await expect(page.locator(".terminal-command-mark")).not.toHaveCount(0);

        // Walk back 15 commands, to step-16, through the event the key and the
        // palette entry both send (the harness mounts no global key handler).
        // Each step lands on the command before, scrolls its prompt to the top
        // and flashes its row.
        await parkPointer(page);
        const closeId = await page
          .locator("[data-testid^='tab-close-']")
          .first()
          .getAttribute("data-testid");
        const tabId = closeId!.slice("tab-close-".length);
        await page.evaluate((tab) => {
          for (let i = 0; i < 15; i++) {
            window.dispatchEvent(
              new CustomEvent("termihub:jump-prev-prompt", { detail: { tabId: tab } })
            );
          }
        }, tabId);
        const flash = page.locator(".terminal-prompt-flash");
        await expect(flash).toHaveCount(1);
        await page.screenshot({ path: join(DIR, jumpShot(viewport, theme)) });

        // The landed prompt is the viewport's top row, and the flash covers it.
        const top = await page.evaluate(
          () => document.querySelector(".xterm-screen")!.getBoundingClientRect().top
        );
        const box = (await flash.boundingBox())!;
        expect(Math.abs(box.y - top)).toBeLessThan(box.height);
      });
    }
  });
}
