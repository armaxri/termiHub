/**
 * #8762: at the smallest window (800x600) and at a large interface size, the
 * window's fixed parts still fit. The interface size is CSS zoom on <html>, so
 * an 800x600 window lays out only 640x480 px at 125 % and 533x400 at 150 %.
 *
 * - With the Transfers panel open at 800x600, the activity bar is shorter than
 *   its items: the ones it has no room for move into "More views" above the
 *   gear. Settings stays whole inside the window, every item is reachable
 *   (in the bar or in the menu), and no item is cut by the bar's edge.
 * - At 125 % and 150 % the same holds without the Transfers panel, and the
 *   sidebar is capped so the terminal keeps 320 layout px (at 150 % the
 *   sidebar's 200 px minimum leaves it the rest, still over 280).
 * - A sidebar widened to 600 px leaves the terminal 320 px at 800x600, and its
 *   stored width is kept.
 * - The tall Customize layout dialog fits the 800x600 window at 150 %: its
 *   footer is inside the window and its body scrolls.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts smallWindowFit --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { boot, id, settle } from "./captureKit";
import { FAILED_TRANSFERS } from "./harness/failedTransfers";
import { SCREENS } from "./surfaces";

const WINDOW = { width: 800, height: 600 };
const TERMINAL_MIN = 320;
/** The activity bar's views and the Log viewer, by test id. */
const BAR_ITEMS = [
  "activity-bar-connections",
  "activity-bar-file-browser",
  "activity-bar-recent-sessions",
  "activity-bar-workspaces",
  "activity-bar-automations",
  "activity-bar-services",
  "activity-bar-network-tools",
  "activity-bar-plugins",
  "activity-bar-logs",
];

test.use({ viewport: WINDOW });

async function setZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((z) => window.__visual.store.setState({ zoomLevel: z } as never), zoom);
  await settle(page);
}

async function shot(page: Page, name: string): Promise<void> {
  const path = join(SCREENS, "small-window-fit", `${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** Settings is whole inside the window and inside the bar. */
async function expectSettingsReachable(page: Page): Promise<void> {
  const settings = page.locator(id("activity-bar-settings"));
  await expect(settings).toBeVisible();
  const box = (await settings.boundingBox())!;
  const bar = (await page.locator(id("activity-bar")).boundingBox())!;
  expect(box.y + box.height, "Settings inside the window").toBeLessThanOrEqual(WINDOW.height + 0.5);
  expect(box.y + box.height, "Settings inside the activity bar").toBeLessThanOrEqual(
    bar.y + bar.height + 0.5
  );
}

/** No item in the bar is cut by its edge, and every item is in the bar or behind More views. */
async function expectEveryItemReachable(page: Page): Promise<void> {
  const bar = (await page.locator(id("activity-bar")).boundingBox())!;
  const hidden: string[] = [];
  for (const item of BAR_ITEMS) {
    const locator = page.locator(`${id("activity-bar")} ${id(item)}`);
    if ((await locator.count()) === 0) {
      hidden.push(item);
      continue;
    }
    const box = (await locator.boundingBox())!;
    expect(box.y + box.height, `${item} whole inside the bar`).toBeLessThanOrEqual(
      bar.y + bar.height + 0.5
    );
  }
  if (hidden.length === 0) return;
  const more = page.locator(id("activity-bar-more"));
  await expect(more, "a More views item holds the hidden items").toBeVisible();
  await more.click();
  const menu = page.locator(id("activity-bar-more-menu"));
  await expect(menu).toBeVisible();
  for (const item of hidden) {
    await expect(menu.locator(id(item)), `${item} in More views`).toBeVisible();
  }
  await shot(page, `more-views-${test.info().title.replace(/\W+/g, "-")}`);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

/** The terminal's width in layout px. */
async function terminalLayoutWidth(page: Page): Promise<number> {
  return page.locator(".terminal-view").evaluate((el) => (el as HTMLElement).offsetWidth);
}

test("the Transfers panel open at 800x600: Settings stays, the rest is behind More views", async ({
  page,
}) => {
  await boot(page, { transfers: FAILED_TRANSFERS }, "dark");
  await expect(page.locator(id("transfer-queue"))).toBeVisible();
  await settle(page);
  await shot(page, "transfers-800x600");
  await expectSettingsReachable(page);
  await expectEveryItemReachable(page);
  // Opening a view from More views shows it, and keeps it in the bar.
  await page.locator(id("activity-bar-more")).click();
  await page.locator(`${id("activity-bar-more-menu")} ${id("activity-bar-plugins")}`).click();
  await settle(page);
  await expect(page.locator(`${id("activity-bar")} ${id("activity-bar-plugins")}`)).toBeVisible();
  await expectSettingsReachable(page);
});

for (const zoom of [1.25, 1.5]) {
  const percent = Math.round(zoom * 100);

  test(`at ${percent} % in an 800x600 window: Settings stays and the terminal keeps its width`, async ({
    page,
  }) => {
    await boot(page, {}, "dark");
    await setZoom(page, zoom);
    await shot(page, `zoom${percent}-800x600`);
    await expectSettingsReachable(page);
    await expectEveryItemReachable(page);
    const sidebar = await page
      .locator(id("sidebar"))
      .evaluate((el) => (el as HTMLElement).offsetWidth);
    const terminal = await terminalLayoutWidth(page);
    const layoutWidth = await page.evaluate(() => document.documentElement.offsetWidth);
    // The terminal keeps its minimum, unless the sidebar is at its own 200 px minimum.
    if (sidebar > 200)
      expect(terminal, "terminal keeps 320 layout px").toBeGreaterThanOrEqual(TERMINAL_MIN - 1);
    else
      expect(terminal, "the sidebar's minimum leaves the terminal the rest").toBeGreaterThan(280);
    expect(sidebar + terminal, "sidebar and terminal fit the window").toBeLessThanOrEqual(
      layoutWidth
    );
  });
}

test("a 600 px sidebar leaves the terminal its minimum at 800x600 and keeps its width", async ({
  page,
}) => {
  await boot(page, {}, "dark");
  await page.evaluate(() => window.__visual.store.getState().setSidebarWidth(600));
  await settle(page);
  await shot(page, "sidebar600-800x600");
  expect(await terminalLayoutWidth(page)).toBeGreaterThanOrEqual(TERMINAL_MIN - 1);
  expect(await page.evaluate(() => window.__visual.store.getState().sidebarWidth)).toBe(600);
});

test("the Customize layout dialog fits and scrolls at 150 % in an 800x600 window", async ({
  page,
}) => {
  await boot(page, {}, "dark");
  await setZoom(page, 1.5);
  await page.evaluate(() => window.__visual.store.getState().setLayoutDialogOpen(true));
  const modal = page.locator(".ui-modal");
  await expect(modal).toBeVisible();
  await settle(page);
  await shot(page, "dialog-zoom150-800x600");
  const box = (await modal.boundingBox())!;
  expect(box.y, "dialog top inside the window").toBeGreaterThanOrEqual(-0.5);
  expect(box.y + box.height, "dialog bottom inside the window").toBeLessThanOrEqual(
    WINDOW.height + 0.5
  );
  const foot = (await modal.locator(".ui-modal__foot").boundingBox())!;
  expect(foot.y + foot.height, "dialog footer inside the window").toBeLessThanOrEqual(
    WINDOW.height + 0.5
  );
  const scrolls = await modal
    .locator(".ui-modal__body")
    .evaluate(
      (el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== "visible"
    );
  expect(scrolls, "the dialog's body scrolls").toBe(true);
});
