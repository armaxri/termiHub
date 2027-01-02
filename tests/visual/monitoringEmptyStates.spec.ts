/**
 * The monitoring dialogs never show a blank area (#8343), from the real
 * components in harness/monitoring-empty-states.html, in Dark and Light:
 * View processes on a host that reports no processes shows the shared empty
 * state with a Refresh instead of a bare column header, and View history with
 * one reading per metric marks each with a dot and says so once, above the
 * list (#8441), instead of a blank chart. On a busy host the process list
 * states its cap, ranks by memory on the host and filters by name (#9208).
 */
import { join } from "node:path";

import { expect, test } from "./visualTest";

import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "monitoring-empty-states");
const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

for (const theme of THEMES) {
  test(`no processes reported shows the empty state in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 640 });
    await page.goto(`/tests/visual/harness/monitoring-empty-states.html?theme=${theme}`);
    const empty = page.locator(id("monitoring-processes-empty"));
    await expect(empty).toBeVisible();
    await expect(empty.locator(".ui-empty__title")).toHaveText("No processes reported");
    await expect(page.locator(id("monitoring-processes-refresh"))).toBeVisible();
    // No bare header row is left behind.
    await expect(page.locator('[role="columnheader"]')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: join(DIR, `processes--${theme}.png`) });
  });

  test(`the process list states its cap, filters, and ranks by memory in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 720 });
    await page.goto(
      `/tests/visual/harness/monitoring-empty-states.html?theme=${theme}&surface=process-list`
    );
    const caption = page.locator(id("process-table-caption"));
    await expect(caption).toHaveText("Top 50 processes by CPU.");
    await expect(page.locator(id("process-row-4242"))).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: join(DIR, `process-list-cpu--${theme}.png`) });

    // MEM% asks the host for its memory top-50: the idle hog leads it (#9208).
    await page.locator(id("process-sort-mem")).click();
    await expect(caption).toHaveText("Top 50 processes by memory.");
    await expect(page.locator('[data-testid^="process-row-"]').first()).toHaveAttribute(
      "data-testid",
      "process-row-4242"
    );
    await parkPointer(page);
    await page.screenshot({ path: join(DIR, `process-list-memory--${theme}.png`) });

    await page.locator(id("process-filter")).fill("node");
    await expect(caption).toHaveText("20 matches.");
    await expect(page.locator('[data-testid^="process-row-"]')).toHaveCount(20);
    await page.screenshot({ path: join(DIR, `process-list-filtered--${theme}.png`) });
  });

  test(`a process's signal is sent from its row menu, not a red button, in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto(
      `/tests/visual/harness/monitoring-empty-states.html?theme=${theme}&surface=process-list`
    );
    await expect(page.locator(id("process-table-caption"))).toBeVisible();
    // No Kill button on any row (#10077); the "…" is hidden at rest.
    await expect(page.locator('[data-testid^="process-kill-"]')).toHaveCount(0);
    const firstRow = page.locator('[data-testid^="process-row-"]').first();
    const more = firstRow.locator("[data-row-menu-button]");
    await expect(more).toHaveCSS("opacity", "0");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(DIR, `process-list-rest--${theme}.png`) });

    // Hover reveals the "…"; its menu offers Send signal….
    await firstRow.hover();
    await expect(more).toHaveCSS("opacity", "1");
    await more.click();
    const menu = page.locator('[role="menu"]');
    await expect(menu.getByRole("menuitem", { name: "Send signal…" })).toBeVisible();
    await page.screenshot({ path: join(DIR, `process-row-menu--${theme}.png`) });
  });

  test(`one reading per metric is shown, not a blank chart, in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 720 });
    await page.goto(
      `/tests/visual/harness/monitoring-empty-states.html?theme=${theme}&surface=history`
    );
    // The note is said once, above the list, not once per metric (#8441).
    const note = page.locator(id("monitoring-history-single-note"));
    await expect(note).toHaveCount(1);
    await expect(note).toHaveText("One reading so far. The charts start with the next one.");
    await expect(page.getByText("One reading so far")).toHaveCount(1);
    for (const key of ["cpu", "memory", "disk", "netRx", "netTx"]) {
      const single = page.locator(id(`monitoring-history-${key}-single`));
      await expect(single).toBeVisible();
      // The dot is drawn: a visible, non-zero box in the accent colour.
      const dot = single.locator(".monitoring-history__dot");
      const box = await dot.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThan(0);
      expect(box?.height ?? 0).toBeGreaterThan(0);
    }
    await expect(page.locator(id("monitoring-history-cpu"))).toContainText("37%");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: join(DIR, `history--${theme}.png`) });
  });
}
