/**
 * #8864: Maximize panel, and the way back out.
 *
 * - The terminal toolbar's "…" menu lists Maximize panel with its key, so a
 *   mouse user finds the feature.
 * - The maximized view says how to restore it ("… to restore") and ends its
 *   head in a labelled Restore panel button. It shows no Close X and never
 *   says "close": next to a tab's title that read as closing the tab.
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts maximizedPanel --workers=1`.
 * The shots land in `test-results/screens/maximized-panel/`.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  settle,
} from "./captureKit";

const STATES = {
  "more-menu": "The terminal toolbar's … menu: can a mouse user find Maximize panel, and its key?",
  maximized:
    "One terminal maximized over the window: is it clear this is a maximized panel, and that Restore panel brings the layout back without closing the tab?",
} as const;

const CAPTURES = new CaptureSet<keyof typeof STATES>("maximized-panel", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Open one local terminal tab. */
async function openTerminal(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab("api", "local", { type: "local", config: {} }, { contentType: "terminal" })
  );
  await page.locator(id("terminal-view-more-actions")).waitFor();
  await settle(page);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`maximized panel at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("the … menu offers Maximize panel and the view restores", async ({ page }) => {
        await boot(page, {}, theme);
        await openTerminal(page);

        await page.locator(id("terminal-view-more-actions")).click();
        const row = page.locator(id("terminal-view-maximize-panel"));
        await expect(row).toContainText("Maximize panel");
        await restPointer(page);
        await CAPTURES.shoot(page, "more-menu", win, theme, id("terminal-view-more-menu"));

        await row.click();
        const overlay = page.locator(id("zoom-overlay"));
        await overlay.waitFor();
        const restore = overlay.locator(id("zoom-overlay-restore"));
        await expect(restore).toHaveText("Restore panel");
        await expect(overlay.locator(id("zoom-overlay-hint"))).toContainText("to restore");
        await expect(overlay.locator(id("modal-close"))).toHaveCount(0);
        await expect(overlay.locator(".ui-modal__head")).not.toContainText(/close/i);
        await restPointer(page);
        await CAPTURES.shoot(page, "maximized", win, theme, id("zoom-overlay"), [
          {
            kind: "clipped-control",
            match: /terminal-input-tab-/,
            why: "the terminal's keyboard input is a 0px off-screen textarea by design",
          },
        ]);

        await restore.click();
        await expect(overlay).toHaveCount(0);
        await expect(page.locator("[data-testid^='tab-close-']")).toHaveCount(1);
      });
    });
  }
}
