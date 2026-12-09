/**
 * Pinned tabs (#7060), in the rendered app: pinned tabs sit first in the strip
 * with a pin where the close X goes, and the tab menu offers "Unpin tab" while
 * its bulk closes say how many pinned tabs they keep.
 *
 * Screenshots land in the usual screens/ folder for human review.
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

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with five tabs and pin "logs" and "jump", in that order. Returns their ids. */
async function bootPinned(page: Page): Promise<Record<string, string>> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const byTitle: Record<string, string> = {};
    for (const title of ["api", "build", "logs", "jump", "scratch"]) {
      byTitle[title] = store
        .getState()
        .addTab(title, "local", local, { contentType: "terminal" }) as string;
    }
    store.getState().setTabPinned(byTitle.logs, true);
    store.getState().setTabPinned(byTitle.jump, true);
    return byTitle;
  });
  await page.locator(`[data-testid="tab-${ids.jump}"]`).waitFor();
  await settle(page);
  return ids;
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`pinned tabs (#7060) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("sit first in the strip with a pin instead of the close X", async ({ page }) => {
      const ids = await bootPinned(page);
      const strip = page.locator("[data-testid=tab-bar] [role=tab]");
      await expect(strip).toHaveCount(5);
      const order = await strip.evaluateAll((tabs) =>
        tabs.map((t) => t.getAttribute("data-testid"))
      );
      expect(order).toEqual(
        ["logs", "jump", "api", "build", "scratch"].map((title) => `tab-${ids[title]}`)
      );
      for (const title of ["logs", "jump"]) {
        await expect(page.locator(`[data-testid="tab-pin-${ids[title]}"]`)).toBeVisible();
        await expect(page.locator(`[data-testid="tab-close-${ids[title]}"]`)).toHaveCount(0);
      }
      await expect(page.locator(`[data-testid="tab-close-${ids.api}"]`)).toHaveCount(1);
      // Show a pinned tab, so a narrow strip scrolls to its start.
      await page.locator(`[data-testid="tab-${ids.jump}"]`).click();
      await settle(page);

      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `strip--${width}x${height}.png`),
      });
    });

    test("the menu offers Unpin and names the pinned tabs a bulk close keeps", async ({ page }) => {
      const ids = await bootPinned(page);
      await page.locator(`[data-testid="tab-${ids.build}"]`).click({ button: "right" });
      const pin = page.locator("[data-testid=tab-context-pin]");
      await pin.waitFor();
      await settle(page);
      await expect(pin).toHaveText(/Pin tab/);
      await expect(page.locator("[data-testid=tab-context-close-others]")).toContainText(
        "keeps 2 pinned"
      );
      await expect(page.locator("[data-testid=tab-context-close-all]")).toContainText(
        "keeps 2 pinned"
      );
      const menu = page.locator("[role=menu]").first();
      const box = (await menu.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `menu-unpinned--${width}x${height}.png`),
      });

      await page.keyboard.press("Escape");
      await page.locator(`[data-testid="tab-${ids.jump}"]`).click({ button: "right" });
      await expect(pin).toHaveText(/Unpin tab/);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `menu-pinned--${width}x${height}.png`),
      });

      // Close all from a pinned tab asks about the three unpinned tabs only
      // (their sessions are live) and leaves the pinned tabs.
      await page.locator("[data-testid=tab-context-close-all]").click();
      const confirm = page.locator("[role=alertdialog]");
      await expect(confirm).toContainText("Close 3 tabs?");
      await confirm.getByRole("button", { name: "Close tabs" }).click();
      await expect(page.locator("[data-testid=tab-bar] [role=tab]")).toHaveCount(2);
    });
  });
}

/**
 * Boot with many tabs, pin `pinned` of them (by title) and activate the last
 * unpinned one, so the strip overflows and scrolls to its end (#7073).
 */
async function bootOverflow(page: Page, pinned: string[]): Promise<Record<string, string>> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const titles = [
    "api",
    "build",
    "logs",
    "jump",
    "db-primary",
    "db-replica",
    "metrics",
    "deploy",
    "staging",
    "scratch",
    "monitoring",
    "last-one",
  ];
  const ids = await page.evaluate(
    ({ titles, pinned }) => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const byTitle: Record<string, string> = {};
      for (const title of titles) {
        byTitle[title] = store
          .getState()
          .addTab(title, "local", local, { contentType: "terminal" }) as string;
      }
      for (const title of pinned) store.getState().setTabPinned(byTitle[title], true);
      return byTitle;
    },
    { titles, pinned }
  );
  await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).click();
  await settle(page);
  await settle(page);
  return ids;
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`pinned tabs in an overflowing strip (#7073) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("stay at the start of the strip while the last tab is shown", async ({ page }) => {
      const ids = await bootOverflow(page, ["logs", "jump"]);
      const bar = page.locator("[data-testid=tab-bar]");
      const barBox = (await bar.boundingBox())!;
      // The strip overflows: the "N more" list is offered.
      await expect(page.locator("[data-testid=tab-bar-more]")).toBeVisible();
      // Both pinned tabs are whole, at the start of the strip, left of the scroller.
      const group = (await page.locator("[data-testid=tab-bar-pinned]").boundingBox())!;
      expect(group.x).toBeLessThanOrEqual(barBox.x + 1);
      for (const title of ["logs", "jump"]) {
        const tab = (await page.locator(`[data-testid="tab-${ids[title]}"]`).boundingBox())!;
        expect(tab.x).toBeGreaterThanOrEqual(barBox.x - 1);
        expect(tab.x + tab.width).toBeLessThanOrEqual(group.x + group.width + 1);
      }
      // The scroller scrolled to the active last tab, which is in view.
      const scroller = page.locator("[data-testid=tab-bar-scroller]");
      expect(await scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      const last = (await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).boundingBox())!;
      const view = (await scroller.boundingBox())!;
      expect(last.x).toBeGreaterThanOrEqual(view.x - 1);
      expect(last.x + last.width).toBeLessThanOrEqual(view.x + view.width + 1);
      // Titles stay while two pinned tabs leave room for an unpinned one.
      await expect(page.locator("[data-testid=tab-bar-pinned]")).not.toHaveClass(/--compact/);
      // The tab order is unchanged for the keyboard: pinned first.
      const order = await page
        .locator("[data-testid=tab-bar] [role=tablist] [role=tab]")
        .evaluateAll((tabs) => tabs.map((t) => t.getAttribute("data-testid")));
      expect(order.slice(0, 2)).toEqual([`tab-${ids.logs}`, `tab-${ids.jump}`]);

      await bar.screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow--${width}x${height}.png`),
      });

      // The tab list leads with the pinned tabs.
      await page.locator("[data-testid=tab-bar-more]").click();
      await page.locator("[data-testid=tab-bar-more-menu]").waitFor();
      const items = await page
        .locator('[data-testid^="tab-bar-more-item-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
      expect(items.slice(0, 2)).toEqual([
        `tab-bar-more-item-${ids.logs}`,
        `tab-bar-more-item-${ids.jump}`,
      ]);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow-list--${width}x${height}.png`),
      });
    });

    test("go icon-only when they would crowd out the unpinned tabs", async ({ page }) => {
      const pinned = [
        "api",
        "build",
        "logs",
        "jump",
        "db-primary",
        "db-replica",
        "metrics",
        "deploy",
        "staging",
        "scratch",
      ];
      const ids = await bootOverflow(page, pinned);
      const group = page.locator("[data-testid=tab-bar-pinned]");
      await expect(group).toHaveClass(/tab-bar__pinned--compact/);
      const bar = (await page.locator("[data-testid=tab-bar]").boundingBox())!;
      const box = (await group.boundingBox())!;
      // At most the strip less one unpinned tab (120px).
      expect(box.width).toBeLessThanOrEqual(Math.max(bar.width / 2, bar.width - 120) + 1);
      // The title is still the tab's accessible name.
      await expect(page.locator(`[data-testid="tab-${ids.api}"]`)).toHaveAccessibleName(/api/);
      // The active last tab is still in view.
      const scroller = (await page.locator("[data-testid=tab-bar-scroller]").boundingBox())!;
      const last = (await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).boundingBox())!;
      expect(last.x + last.width).toBeLessThanOrEqual(scroller.x + scroller.width + 1);
      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow-compact--${width}x${height}.png`),
      });
    });
  });
}
