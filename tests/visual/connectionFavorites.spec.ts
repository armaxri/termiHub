/**
 * Favorite connections (#7230), in the rendered app.
 *
 * - The pinned Favorites group sits above Saved and lists the starred
 *   connections; it collapses from its header.
 * - A row shows its star on hover; the row menu offers "Add to favorites" or
 *   "Remove from favorites".
 * - Nothing starred: no Favorites group.
 *
 * Screenshots land in screens/connection-favorites/ for human review, in the
 * dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const row = (page: Page, id: string) => page.locator(`[data-testid="connection-item-${id}"]`);
const group = (page: Page) => page.locator('[data-testid="favorites-group"]');

function scenario(starred: string[]): VisualScenario {
  return {
    populated: true,
    extraConnections: ["prod-web", "staging-db", "build-box"].map((name) => ({
      id: `fav-${name}`,
      name,
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
      ...(starred.includes(name) ? { favorite: true } : {}),
    })),
  };
}

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string, s: VisualScenario): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, s);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await row(page, "fav-prod-web").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "connection-favorites", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

for (const theme of ["dark", "light"] as const) {
  test(`the Favorites group lists the starred connections above Saved (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme, scenario(["prod-web", "build-box"]));
    await expect(group(page)).toBeVisible();
    const rows = group(page).locator('[role="treeitem"]');
    await expect(rows).toHaveText(["prod-web", "build-box"]);
    const groupBox = await group(page).boundingBox();
    const savedBox = await page
      .locator('[data-testid="connection-list-group-connections"]')
      .boundingBox();
    expect(groupBox!.y).toBeLessThan(savedBox!.y);
    await shot(page, testInfo, `group-${theme}`, `Favorites above Saved (${theme})`);

    await rows.first().hover();
    await expect(page.locator('[data-testid="favorite-unstar-saved:fav-prod-web"]')).toBeVisible();
    await shot(page, testInfo, `group-hover-${theme}`, `a favorite's star on hover (${theme})`);

    await rows.first().click({ button: "right" });
    await expect(page.locator("[data-testid=context-favorite-remove]")).toContainText(
      "Remove from favorites"
    );
    await shot(page, testInfo, `group-menu-${theme}`, `a favorite's menu (${theme})`);
    await page.keyboard.press("Escape");

    await page.locator('[data-testid="favorites-group-toggle"]').click();
    await expect(rows).toHaveCount(0);
    await shot(page, testInfo, `group-collapsed-${theme}`, `Favorites collapsed (${theme})`);
  });

  test(`a row's star and menu add it to favorites (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme, scenario([]));
    await expect(group(page)).toHaveCount(0);

    await row(page, "fav-staging-db").hover();
    const star = page.locator('[data-testid="connection-favorite-fav-staging-db"]');
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute("aria-label", "Add to favorites");
    await shot(page, testInfo, `row-star-${theme}`, `the row's star on hover (${theme})`);

    await row(page, "fav-staging-db").click({ button: "right" });
    await expect(page.locator("[data-testid=context-connection-favorite]")).toContainText(
      "Add to favorites"
    );
    await shot(page, testInfo, `row-menu-${theme}`, `Add to favorites in the row menu (${theme})`);
    await page.locator("[data-testid=context-connection-favorite]").click();
    await expect(group(page).locator('[role="treeitem"]')).toHaveText(["staging-db"]);
    await shot(page, testInfo, `starred-${theme}`, `the starred row in Favorites (${theme})`);
  });
}
