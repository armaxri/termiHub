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
 *   terminal keeps 320 layout px: at 125 % the sidebar is capped beside it; at
 *   150 % even the sidebar's 200 px minimum would leave less, so the sidebar
 *   leaves the row and an activity-bar item opens it as a drawer over the
 *   terminal, which Escape closes (#8770). F6 out of it, or Enter on a
 *   connection row in it, closes it: the terminal then has focus and nothing
 *   covers it (#9024).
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
    const terminal = await terminalLayoutWidth(page);
    const layoutWidth = await page.evaluate(() => document.documentElement.offsetWidth);
    // The terminal keeps its minimum: the sidebar is capped beside it, or, where
    // even its 200 px minimum would leave less (150 %), it leaves the row (#8770).
    expect(terminal, "terminal keeps 320 layout px").toBeGreaterThanOrEqual(TERMINAL_MIN - 1);
    const inRow = page.locator(`.app__main > ${id("sidebar")}`);
    const sidebar =
      (await inRow.count()) > 0 ? await inRow.evaluate((el) => (el as HTMLElement).offsetWidth) : 0;
    expect(sidebar + terminal, "sidebar and terminal fit the window").toBeLessThanOrEqual(
      layoutWidth
    );
  });
}

test("at 150 % in an 800x600 window the sidebar opens as a drawer over the terminal", async ({
  page,
}) => {
  await boot(page, {}, "dark");
  await setZoom(page, 1.5);
  const collapsedBefore = await page.evaluate(
    () => window.__visual.store.getState().sidebarCollapsed
  );
  // Too narrow for the sidebar beside the terminal: it is not in the row.
  await expect(page.locator(id("sidebar"))).toHaveCount(0);
  const terminalBefore = await terminalLayoutWidth(page);
  expect(terminalBefore, "terminal keeps 320 layout px").toBeGreaterThanOrEqual(TERMINAL_MIN - 1);

  // An activity-bar item opens its view as a drawer over the terminal.
  await page.locator(id("activity-bar-connections")).click();
  const drawer = page.locator(id("sidebar-drawer"));
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(id("sidebar"))).toBeVisible();
  await settle(page);
  await shot(page, "drawer-zoom150-800x600");
  const drawerBox = (await drawer.boundingBox())!;
  const terminalBox = (await page.locator(".terminal-view").boundingBox())!;
  expect(drawerBox.x, "the drawer starts over the terminal").toBeLessThanOrEqual(
    terminalBox.x + 0.5
  );
  expect(drawerBox.x + drawerBox.width, "the drawer covers part of the terminal").toBeGreaterThan(
    terminalBox.x
  );
  expect(await terminalLayoutWidth(page), "the drawer does not push the terminal").toBe(
    terminalBefore
  );
  // Focus moved into the drawer.
  expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);

  // Escape closes it and hands focus back to the item.
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page.locator(id("activity-bar-connections"))).toBeFocused();
  // The user's collapsed state was never written.
  expect(await page.evaluate(() => window.__visual.store.getState().sidebarCollapsed)).toBe(
    collapsedBefore
  );
});

test("at 150 % in an 800x600 window the drawer closes when a connection opens from it or focus leaves it (#9024)", async ({
  page,
}) => {
  await boot(
    page,
    {
      extraConnections: [
        {
          id: "drawer-local",
          name: "drawer-local",
          folderId: null,
          config: { type: "local", config: { shell: "bash" } },
        },
      ],
    },
    "dark"
  );
  await setZoom(page, 1.5);
  const drawer = page.locator(id("sidebar-drawer"));
  const terminalView = page.locator(".terminal-view");
  const focusInTerminal = () => terminalView.evaluate((el) => el.contains(document.activeElement));

  // F6 out of the drawer: focus moves to the terminal area, the drawer closes.
  await page.locator(id("activity-bar-connections")).click();
  await expect(drawer).toBeVisible();
  await settle(page);
  await page.keyboard.press("F6");
  await expect(drawer).toHaveCount(0);
  expect(await focusInTerminal(), "F6 moved focus to the terminal area").toBe(true);

  // Enter on a connection row opens it; the drawer closes and the terminal is
  // fully visible with focus in it.
  await page.locator(id("activity-bar-connections")).click();
  await expect(drawer).toBeVisible();
  const row = page.locator(id("connection-item-drawer-local"));
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(drawer).toHaveCount(0);
  await settle(page);
  await shot(page, "drawer-closed-after-connect-zoom150-800x600");
  expect(await focusInTerminal(), "focus went to the opened terminal").toBe(true);
  const terminalBox = (await terminalView.boundingBox())!;
  const covering = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest(".terminal-view") !== null,
    { x: terminalBox.x + 4, y: terminalBox.y + terminalBox.height / 2 }
  );
  expect(covering, "nothing covers the terminal's left edge").toBe(true);
});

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
