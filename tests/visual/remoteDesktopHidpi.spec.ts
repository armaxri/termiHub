/**
 * #6928: the remote-desktop canvas is sharp on HiDPI screens. Renders the real
 * canvas (harness/remote-desktop-hidpi.html) with an 800×500 one-pixel-stripe
 * frame in a 400×250 box at device scale factors 1 and 2, checks the bitmap is
 * sized in device pixels and the stripes survive at 1:1, and saves a
 * screenshot of each to `test-results/screens/remote-desktop-hidpi/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "remote-desktop-hidpi");
const CANVAS = '[data-testid="remote-desktop-canvas"]';

interface CanvasReport {
  bitmap: [number, number];
  css: [number, number];
  /** Red channel of the first 8 pixels of a stripe row. */
  stripes: number[];
}

/** Open the gallery in `mode` and wait for the test frame to be painted. */
async function open(page: Page, mode: string): Promise<CanvasReport> {
  await page.goto(`/tests/visual/harness/remote-desktop-hidpi.html?mode=${mode}`);
  await page.waitForFunction(
    (sel) => {
      const canvas = document.querySelector<HTMLCanvasElement>(sel);
      if (!canvas || canvas.width === 0) return false;
      const px = canvas.getContext("2d")?.getImageData(0, 0, 1, 1).data;
      return px !== undefined && px[3] === 255;
    },
    CANVAS,
    { timeout: 10_000 }
  );
  return page.evaluate((sel) => {
    const canvas = document.querySelector<HTMLCanvasElement>(sel) as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const row = canvas.getContext("2d")?.getImageData(0, 10, 8, 1).data ?? [];
    const stripes = Array.from({ length: 8 }, (_, i) => row[i * 4]);
    return {
      bitmap: [canvas.width, canvas.height] as [number, number],
      css: [Math.round(rect.width), Math.round(rect.height)] as [number, number],
      stripes,
    };
  }, CANVAS);
}

test.use({ viewport: { width: 640, height: 400 } });

test.describe("device scale factor 2", () => {
  test.use({ deviceScaleFactor: 2 });

  test("1:1 shows one remote pixel per device pixel", async ({ page }) => {
    const report = await open(page, "pixel");
    expect(report.bitmap).toEqual([800, 500]);
    expect(report.css).toEqual([400, 250]);
    expect(report.stripes).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
    await page.locator('[data-testid="rd-hidpi-box"]').screenshot({
      path: join(DIR, "pixel-dpr2.png"),
    });
  });

  test("fit sizes the bitmap in device pixels and keeps 1-pixel detail", async ({ page }) => {
    const report = await open(page, "fit");
    expect(report.bitmap).toEqual([800, 500]);
    expect(report.stripes).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
    await page.locator('[data-testid="rd-hidpi-box"]').screenshot({
      path: join(DIR, "fit-dpr2.png"),
    });
  });

  test("match window asks for the device-pixel size at 200 %", async ({ page }) => {
    await open(page, "match");
    await expect
      .poll(() => page.evaluate(() => window.__RD_RESIZES__.at(-1)), { timeout: 5_000 })
      .toEqual([800, 500, 200]);
  });
});

test.describe("device scale factor 1", () => {
  test.use({ deviceScaleFactor: 1 });

  test("fit smooths the 2× downscale instead of dropping rows", async ({ page }) => {
    const report = await open(page, "fit");
    expect(report.bitmap).toEqual([400, 250]);
    // Every stripe pair averages to grey; nearest-neighbour would keep one of them.
    for (const value of report.stripes) {
      expect(value).toBeGreaterThan(40);
      expect(value).toBeLessThan(215);
    }
    await page.locator('[data-testid="rd-hidpi-box"]').screenshot({
      path: join(DIR, "fit-dpr1.png"),
    });
  });

  test("match window asks for the CSS size at 100 %", async ({ page }) => {
    await open(page, "match");
    await expect
      .poll(() => page.evaluate(() => window.__RD_RESIZES__.at(-1)), { timeout: 5_000 })
      .toEqual([400, 250, 100]);
  });
});
