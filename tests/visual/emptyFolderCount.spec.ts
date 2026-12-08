/**
 * #6895: an empty collapsed folder showed a "0" at its row's end. A count
 * says how much a closed folder hides; for an empty one the "0" was noise
 * (opened, it shows the empty-folder hint). Rendered in the populated
 * scenario, whose Customers and Lab folders are empty and collapsed: no
 * count shows on them, their names still say "0 connections", and the
 * screenshot lands in screens/ for review.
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

const folderRow = (page: Page, id: string) => page.locator(`[data-testid="folder-toggle-${id}"]`);

test.use({ viewport: { width: 1100, height: 720 } });

for (const theme of ["dark", "light"] as const) {
  test(`an empty collapsed folder shows no 0 count (${theme})`, async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { populated: true, iconStyles: true };
    });
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await folderRow(page, "Lab").waitFor();
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);

    for (const id of ["Customers", "Lab"]) {
      const row = folderRow(page, id);
      await expect(row).toHaveAttribute("aria-expanded", "false");
      await expect(row).toHaveAttribute("aria-label", `${id}, 0 connections`);
      await expect(page.locator(`[data-testid="folder-toggle-${id}-count"]`)).toHaveCount(0);
      // Nothing drawn after the name: the row's visible text is the name alone.
      expect((await row.innerText()).trim()).toBe(id);
    }

    const file = join(SCREENS, "empty-folder-count", `collapsed-${theme}.png`);
    await page
      .locator('[data-testid="sidebar"]')
      .screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`empty collapsed folders (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  });
}
