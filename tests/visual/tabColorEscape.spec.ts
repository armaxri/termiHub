/**
 * #10011: one Escape closes the tab colour dialog. The dialog focuses its
 * first swatch as it opens; that swatch's tooltip (#9871) opened on the focus
 * and, as the top layer, took the first Escape, so the dialog stayed open.
 *
 * Opened the way a user does, from the tab's right-click menu, at the
 * minimum window.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts tabColorEscape --workers=1`.
 */

import { expect, test } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

test.use({ viewport: { width: 800, height: 600 } });

test("one Escape closes the tab color dialog (800x600)", async ({ page }) => {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Shell",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string
  );

  await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
  await page.locator("[data-testid='tab-context-set-color']").click();
  const apply = page.locator("[data-testid='color-picker-apply']");
  await expect(apply).toBeVisible();
  // The dialog starts on the first swatch, with no tooltip over it.
  await expect(page.locator("[data-testid='color-picker-swatch-ef4444']")).toBeFocused();
  await expect(page.locator("[role=tooltip]")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(apply).toHaveCount(0);
});
