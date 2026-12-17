/**
 * The one bar (#8079), rendered: the monitoring menu's usage and per-core bars,
 * the Transfers rows (wide and compact) and the X server setup dialog, in every
 * built-in theme, with low values (0–15%) where a track you cannot see reads as
 * "no bar". For every bar it measures the drawn track boundary against the
 * surface behind the bar (3:1, WCAG 2.2 SC 1.4.11) and checks that it is the
 * shared `ui-progress`; then it screenshots each surface for review.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts bars --workers=1`.
 * The shots land in `test-results/screens/bars/`, named `<surface>--<theme>.png`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = [
  "dark",
  "light",
  "solarized-dark",
  "solarized-light",
  "high-contrast-dark",
  "high-contrast-light",
] as const;

/** Each surface, the element to screenshot and how many bars it draws. */
const SURFACES = {
  monitoring: { target: "[data-testid=bars-monitoring]", bars: 4 + 8 },
  transfers: { target: "[data-testid=bars-transfers]", bars: 5 * 2 },
  xserver: { target: "[role=dialog]", bars: 1 },
} as const;

test.use({ viewport: { width: 1300, height: 900 } });

interface BarReading {
  shared: boolean;
  role: string | null;
  border: string;
  surface: string;
  ratio: number;
}

for (const [surface, { target, bars }] of Object.entries(SURFACES)) {
  test(`${surface}: every bar is the shared bar on a visible track, in every theme`, async ({
    page,
  }, testInfo) => {
    for (const theme of THEMES) {
      await page.goto(`/tests/visual/harness/bars.html?theme=${theme}&surface=${surface}`);
      const shot = page.locator(target);
      await shot.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const readings: BarReading[] = await page.evaluate(() => {
        const rgb = (color: string) => {
          const [r, g, b, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
          return { r, g, b, a };
        };
        const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
          const lin = (c: number) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        };
        /** The first opaque background behind `el` (not its own). */
        const behind = (el: Element) => {
          for (let node = el.parentElement; node; node = node.parentElement) {
            const bg = getComputedStyle(node).backgroundColor;
            if (rgb(bg).a > 0.99) return bg;
          }
          return getComputedStyle(document.body).backgroundColor;
        };
        return Array.from(document.querySelectorAll("[role=progressbar], [role=meter]")).map(
          (bar) => {
            const border = getComputedStyle(bar).borderTopColor;
            const surface = behind(bar);
            const [l1, l2] = [luminance(rgb(border)), luminance(rgb(surface))];
            return {
              shared: bar.classList.contains("ui-progress"),
              role: bar.getAttribute("role"),
              border,
              surface,
              ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
            };
          }
        );
      });

      expect(readings, `${theme}: one bar per reading`).toHaveLength(bars);
      for (const reading of readings) {
        expect(reading.shared, `${theme}: a ${reading.role} that is not ui-progress`).toBe(true);
        expect(
          reading.ratio,
          `${theme}: track ${reading.border} on ${reading.surface}`
        ).toBeGreaterThanOrEqual(3);
      }

      const file = join(SCREENS, "bars", `${surface}--${theme}.png`);
      await shot.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`${surface} bars (${theme})`, { path: file, contentType: "image/png" });
    }
  });
}
