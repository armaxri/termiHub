/**
 * A setting picked in the command palette lands on the setting itself (#8736),
 * in the rendered app at the minimum window and the usual one, in dark and
 * light: Settings opens on its page with the field in view, its control
 * focused and the field briefly highlighted, as every anchored jump is.
 *
 * Screenshots land in screens/palette-setting-jump/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

/** Pick `testId`'s row after typing `query` into the palette. */
async function pick(page: Page, query: string, testId: string): Promise<void> {
  await page.evaluate(() => window.__visual.store.getState().setCommandPaletteOpen(true));
  await page.locator(id("command-palette-input")).fill(query);
  await page.locator(id(testId)).click();
}

/** The field anchored at `anchor` in the shown Settings panel. */
function field(page: Page, anchor: string) {
  return page.locator(`${SETTINGS_PANEL} [data-settings-anchor="${anchor}"]`);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`palette setting jump at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "palette-setting-jump", `${name}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${size}, ${theme})`, { path, contentType: "image/png" });
      }

      for (const [query, setting, label] of [
        // Far down a long page: the top of Terminal would not show it.
        ["scrollback", "scrollbackBuffer", "Scrollback buffer"],
        ["copy text when", "copyOnSelect", "Copy text when it is selected"],
      ] as const) {
        test(`lands on ${label}: in view, focused, highlighted`, async ({ page }) => {
          await boot(page, theme);
          await pick(page, query, `command-palette-item-setting:${setting}`);

          const target = field(page, `setting-${setting}`);
          await expect(target).toBeVisible();
          await expect(target).toContainText(label);
          await expect(target).toBeInViewport();
          // Its control holds focus, so the keyboard continues from the setting.
          const focusedInside = await target.evaluate((el) => el.contains(document.activeElement));
          expect(focusedInside, "focus is in the field").toBe(true);
          await expect(target).toHaveAttribute("data-settings-anchor-flash", "");
          await shoot(page, setting);

          // The highlight is brief: it goes without a click.
          await expect(target).not.toHaveAttribute("data-settings-anchor-flash", /.*/, {
            timeout: 5000,
          });
        });
      }
    });
  }
}
