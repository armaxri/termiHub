/**
 * A three-way split's active panel and sizing (#7062), in the rendered app:
 * the active panel is framed and its tab strip tinted (the others are not),
 * the toolbar's layout buttons name it, a divider double-click evens out its
 * two neighbours, and a panel cannot be dragged below the pixel minimum.
 *
 * Screenshots land in screens/split-panel-clarity/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { settle } from "./captureKit";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

/** Panel ids of the split: left ("api", "build"), top right ("logs"), bottom right ("db"). */
interface ThreeWay {
  left: string;
  topRight: string;
  bottomRight: string;
}

/** Boot a three-way split in `theme` with the top-right panel active. */
async function bootThreeWay(page: Page, theme: string): Promise<ThreeWay> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  const local = { type: "local", config: {} };
  const panelIds = async (count: number): Promise<string[]> => {
    const panes = page.locator('[data-testid^="panel-content-"]');
    await expect(panes).toHaveCount(count);
    return panes.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-testid")!.replace("panel-content-", ""))
    );
  };
  // Each split is filled at once (a new panel is the active one, so a tab
  // added without a panel lands in it), so no empty panel is ever shown.
  await page.evaluate((cfg) => {
    const s = window.__visual.store.getState();
    s.addTab("api", "local", cfg, { contentType: "terminal" });
    s.addTab("build", "local", cfg, { contentType: "terminal" });
    s.splitPanel("horizontal");
    s.addTab("logs", "local", cfg, { contentType: "terminal" });
    s.splitPanel("vertical");
    s.addTab("db", "local", cfg, { contentType: "terminal" });
  }, local);
  const [left, topRight, bottomRight] = await panelIds(3);
  await page.evaluate((top) => window.__visual.store.getState().setActivePanel(top), topRight);
  const panels = { left, topRight, bottomRight };
  await expect(page.locator(`[data-testid="panel-content-${topRight}"]`)).toHaveClass(
    /split-view__panel-content--active/
  );
  await settle(page);
  return panels;
}

/** The width of the active-panel frame drawn by the panel's `::after`. */
function frameWidth(page: Page, panelId: string): Promise<number> {
  return page
    .locator(`[data-testid="panel-content-${panelId}"]`)
    .evaluate((el) => parseFloat(getComputedStyle(el, "::after").borderTopWidth) || 0);
}

for (const theme of ["dark", "light", "high-contrast-dark"] as const) {
  test.describe(`three-way split active panel (#7062), ${theme}`, () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("frames only the active panel and names it in the toolbar", async ({ page }) => {
      const panels = await bootThreeWay(page, theme);

      expect(await frameWidth(page, panels.topRight)).toBeGreaterThan(0);
      expect(await frameWidth(page, panels.left)).toBe(0);
      expect(await frameWidth(page, panels.bottomRight)).toBe(0);

      // The active panel's tab strip is tinted, unlike the others'.
      const stripBg = (panelId: string) =>
        page
          .locator(`[data-testid="panel-content-${panelId}"] .tab-bar`)
          .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(await stripBg(panels.topRight)).not.toBe(await stripBg(panels.left));

      await expect(page.locator("[data-testid=terminal-view-close-panel]")).toHaveAttribute(
        "aria-label",
        /^Close panel 2 of 3\b/
      );
      await expect(page.locator("[data-testid=terminal-view-split-horizontal]")).toHaveAttribute(
        "aria-label",
        /^Split panel 2 of 3 right\b/
      );

      await page.screenshot({
        path: join(SCREENS, "split-panel-clarity", `three-way--${theme}--1280x800.png`),
      });
    });
  });
}

test.describe("evening out and the minimum panel size (#7062)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("double-clicking a divider evens out its neighbours", async ({ page }) => {
    const panels = await bootThreeWay(page, "dark");
    const handle = page.locator('.split-view__resize-handle[aria-orientation="vertical"]');
    const width = async (panelId: string) =>
      (await page.locator(`[data-testid="panel-content-${panelId}"]`).boundingBox())!.width;

    // Drag the vertical divider well to the right, then even it out again.
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await settle(page);
    expect(Math.abs((await width(panels.left)) - (await width(panels.topRight)))).toBeGreaterThan(
      100
    );

    await handle.dblclick();
    await settle(page);
    expect(Math.abs((await width(panels.left)) - (await width(panels.topRight)))).toBeLessThan(4);
  });

  test("a panel stops at the pixel minimum when dragged", async ({ page }) => {
    const panels = await bootThreeWay(page, "dark");
    const handle = page.locator('.split-view__resize-handle[aria-orientation="vertical"]');
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(790, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await settle(page);

    const right = (await page
      .locator(`[data-testid="panel-content-${panels.topRight}"]`)
      .boundingBox())!;
    expect(right.width).toBeGreaterThanOrEqual(159);

    await page.screenshot({
      path: join(SCREENS, "split-panel-clarity", "minimum-size--dark--800x600.png"),
    });
  });
});
