/**
 * Settings search (#7139), checked in the rendered app at 1280×800:
 *
 * - a query of several words finds a setting whose words are spread over its
 *   label and keywords ("dark theme" → Theme);
 * - a shortcut action's name lists it as a result, and choosing it opens
 *   Settings ▸ Keyboard filtered to it;
 * - a search that finds nothing offers next steps instead of a dead end.
 *
 * Screenshots land in screens/settings-search/ for human review.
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

const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const SEARCH = `${SETTINGS_PANEL} .settings-search input`;
const OUT = join(SCREENS, "settings-search");

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab();
  });
  await page.locator(SETTINGS_PANEL).waitFor();
  await settle(page);
}

test("several words find a setting in any order (#7139)", async ({ page }) => {
  await openSettings(page);
  await page.locator(SEARCH).fill("dark theme");
  await expect(page.locator("[data-testid=settings-result-path-appearance]")).toBeVisible();
  await expect(page.locator("[data-testid=settings-no-results]")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "dark-theme.png") });
});

test("a shortcut action is a result that opens Keyboard at it (#7139)", async ({ page }) => {
  await openSettings(page);
  await page.locator(SEARCH).fill("toggle sidebar");
  const result = page.locator("[data-testid=settings-shortcut-result-toggle-sidebar]");
  await expect(result).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "shortcut-results.png") });

  await page.locator(SEARCH).fill("split");
  await expect(page.locator("[data-testid=settings-shortcut-result-split-right]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "shortcut-results-split.png") });

  await page.locator(SEARCH).fill("toggle sidebar");
  await result.click();
  await expect(page.locator("[data-testid=settings-nav-keyboard]")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.locator("[data-testid=keyboard-settings-search]")).toHaveValue(
    "Toggle sidebar"
  );
  await expect(page.locator("[data-testid=keybinding-row-toggle-sidebar]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "keyboard-filtered.png") });
});

test("a search that finds nothing offers next steps (#7139)", async ({ page }) => {
  await openSettings(page);
  await page.locator(SEARCH).fill("zzz nothing here");
  const empty = page.locator("[data-testid=settings-no-results]");
  await expect(empty).toBeVisible();
  await expect(page.locator("[data-testid=settings-no-results-clear]")).toBeVisible();
  await expect(page.locator("[data-testid=settings-no-results-shortcuts]")).toBeVisible();
  await expect(page.locator("[data-testid=settings-no-results-palette]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "no-results.png") });

  await page.locator("[data-testid=settings-no-results-clear]").click();
  await expect(page.locator(SEARCH)).toHaveValue("");
  await expect(empty).toHaveCount(0);
});
