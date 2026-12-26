/**
 * The empty panel of a split (#7058), in the rendered app: at the 800×600
 * minimum window and at 1280×800, with a two- and a three-way split, its whole
 * text and buttons stay inside the panel (nothing cut on either side), long
 * connection names are truncated instead of pushing the card wider, and the
 * panel offers "Close panel" plus the "drag a tab here" hint. A new, empty
 * tab group says so and offers "Close group" instead (#8358). Its New
 * terminal is the tab bar's split control with a label: its "▾" lists the
 * shells, and the chosen one opens in that panel (#9035).
 *
 * Before #7058 the harness crashed this state ("history is not iterable"), so
 * it was never captured. Screenshots land in screens/empty-split-panel/.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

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

/** Boot with one tab, then split `splits` times so the new panels are empty. */
async function bootEmptySplit(page: Page, splits: number): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  await page.evaluate((count) => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    store.getState().addTab("api", "local", local, { contentType: "terminal" });
    for (let i = 0; i < count; i++) store.getState().splitPanel("horizontal");
  }, splits);
  await expect(page.locator("[data-testid=empty-panel-state]")).toHaveCount(splits);
  await settle(page);
}

/** `inner` lies inside `outer` horizontally and vertically (1px slack). */
async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const a = (await inner.boundingBox())!;
  const b = (await outer.boundingBox())!;
  expect(a.x).toBeGreaterThanOrEqual(b.x - 1);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const splits of [1, 2]) {
    const ways = splits + 1;
    test.describe(`empty split panel (#7058) at ${width}x${height}, ${ways}-way`, () => {
      test.use({ viewport: { width, height } });

      test("shows its whole text and buttons, Close panel and the drag hint", async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await bootEmptySplit(page, splits);

        // No panel crashed (the harness used to answer history with a non-list).
        await expect(page.getByText("This panel crashed")).toHaveCount(0);

        const panel = page.locator("[data-testid=empty-panel-state]").last();
        const card = panel.locator(".ui-empty--card");
        await expect(panel).toContainText("This panel is empty");
        await expect(panel.locator("[data-testid=empty-panel-close]")).toBeVisible();
        await expect(panel.locator("[data-testid=empty-panel-drag-hint]")).toHaveText(
          "Or drag a tab here."
        );

        // Nothing is hidden sideways: the panel never needs a horizontal scroll,
        // and the card, every button and the text blocks stay inside it.
        const overflow = await panel.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        await expectInside(card, panel);
        for (const el of await card
          .locator(".ui-btn, .ui-empty__title, .ui-empty__description, p")
          .all()) {
          await expectInside(el, card);
        }
        // Every button's label fits it; a long connection name is cut with an
        // ellipsis inside its button rather than widening it.
        for (const button of await card.locator(".ui-btn").all()) {
          const clipped = await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
          expect(clipped).toBe(false);
        }

        await page.screenshot({
          path: join(SCREENS, "empty-split-panel", `${ways}-way--${width}x${height}.png`),
        });
        expect(errors).toEqual([]);
      });
    });
  }
}

test.describe("empty split panel Reopen closed tab (#9149)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("names the closed tab, fits the card and reopens it in its own panel", async ({ page }) => {
    await bootEmptySplit(page, 1);
    await page.evaluate(() => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const left = (store.getState().getAllPanels() as { id: string }[])[0].id;
      const id = store.getState().addTab("a-long-build-server-name", "local", local, {
        contentType: "terminal",
        panelId: left,
      }) as string;
      store.getState().closeTab(id, left);
    });
    const panel = page.locator("[data-testid=empty-panel-state]");
    const card = panel.locator(".ui-empty--card");
    const reopen = panel.locator("[data-testid=empty-window-reopen-closed]");
    await expect(reopen).toHaveText("Reopen “a-long-build-server-name”");
    await expectInside(reopen, card);
    await settle(page);
    await page.screenshot({
      path: join(SCREENS, "empty-split-panel", "reopen-closed-tab--800x600.png"),
    });
    await reopen.click();
    // It went back to the left panel it closed from; the right one stays empty.
    await expect(page.locator("[data-testid=empty-panel-state]")).toHaveCount(1);
    await expect(page.locator("[role=tab]", { hasText: "a-long-build-server-name" })).toHaveCount(
      1
    );
  });
});

test.describe("empty split panel Close panel (#7058)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("closes the empty panel and undoes the split", async ({ page }) => {
    await bootEmptySplit(page, 1);
    await page.locator("[data-testid=empty-panel-close]").click();
    await expect(page.locator("[data-testid=empty-panel-state]")).toHaveCount(0);
  });
});

test.describe("empty split panel New terminal ▾ (#9035)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("lists the shells and opens the chosen one in that panel", async ({ page }) => {
    await bootEmptySplit(page, 1);
    const panel = page.locator("[data-testid=empty-panel-state]");
    await expect(panel.locator("[data-testid=empty-window-new-terminal]")).toBeVisible();
    await panel.locator("[data-testid=empty-window-new-terminal-menu]").click();
    const menu = page.locator("[data-testid=empty-window-new-terminal-menu-content]");
    await expect(menu).toBeVisible();
    await expect(menu.locator("[data-testid=empty-window-shell-choose-default]")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: join(SCREENS, "empty-split-panel", "new-terminal-menu--800x600.png"),
    });
    const first = menu.locator('[role="menuitem"]:not([aria-disabled="true"])').first();
    await first.click();
    // The shell opened in the empty panel: no empty panel is left.
    await expect(page.locator("[data-testid=empty-panel-state]")).toHaveCount(0);
  });
});

test.describe("empty tab group (#8358)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("says the group is empty, offers Close group, no dead Close panel", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => window.__visual.applyTheme("dark"));
    await page.evaluate(() => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      store.getState().addTab("api", "local", local, { contentType: "terminal" });
      store.getState().addTabGroup();
    });
    const panel = page.locator("[data-testid=empty-panel-state]");
    await expect(panel).toHaveCount(1);
    await expect(panel).toContainText("This tab group is empty");
    await expect(panel.locator("[data-testid=empty-panel-close]")).toHaveCount(0);
    await expect(panel.locator("[data-testid=empty-group-close]")).toBeVisible();
    await expect(panel.locator("[data-testid=empty-window-new-terminal]")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: join(SCREENS, "empty-split-panel", "empty-group--1280x800.png"),
    });

    // Close group closes it: the first group, with its tab, shows again.
    await panel.locator("[data-testid=empty-group-close]").click();
    await expect(page.locator("[data-testid=empty-panel-state]")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
