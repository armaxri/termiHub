/**
 * #7929: tabs and tab-group chips rename in place, with the shared inline
 * rename field of every named item (#7908): F2 on the focused tab or chip
 * turns its name into the field, sized to the tab, and no dialog opens.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "inline-tab-rename");

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with three tabs in two groups. Returns the tab ids and the second group's id. */
async function boot(page: Page, theme: "dark" | "light") {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    // A second group shows the chips; its tabs are the strip's.
    const group = store.getState().addTabGroup("Staging");
    const tabs = ["web-01", "build", "logs"].map(
      (title) =>
        store.getState().addTab(title, "local", local, { contentType: "terminal" }) as string
    );
    return { tabs, group };
  });
  await page.locator(`[data-testid="tab-${ids.tabs[2]}"]`).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
  return ids;
}

/** The field lies inside `owner` and nothing modal is open. */
async function expectInlineIn(page: Page, owner: string, field: string): Promise<void> {
  const ownerBox = (await page.locator(`[data-testid="${owner}"]`).boundingBox())!;
  const fieldBox = (await page.locator(`[data-testid="${field}"]`).boundingBox())!;
  expect(fieldBox.x).toBeGreaterThanOrEqual(ownerBox.x - 0.5);
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(ownerBox.x + ownerBox.width + 0.5);
  expect(fieldBox.y).toBeGreaterThanOrEqual(ownerBox.y - 0.5);
  expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(ownerBox.y + ownerBox.height + 0.5);
  await expect(page.locator(`[data-testid="${field}"]`)).toBeFocused();
  await expect(page.locator(".ui-modal")).toHaveCount(0);
  await expect(page.getByText("Rename tab")).toHaveCount(0);
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`inline tab rename (#7929), ${theme}`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

    test("F2 on the focused tab renames it in place", async ({ page }) => {
      mkdirSync(DIR, { recursive: true });
      const { tabs } = await boot(page, theme);
      const tab = `tab-${tabs[2]}`;
      await page.locator(`[data-testid="${tab}"]`).focus();
      await page.keyboard.press("F2");
      const field = `tab-rename-input-${tabs[2]}`;
      await page.locator(`[data-testid="${field}"]`).waitFor();
      await settle(page);
      await expectInlineIn(page, tab, field);
      await page.screenshot({
        path: join(DIR, `tab-f2--${theme}.png`),
        clip: { x: 300, y: 0, width: 700, height: 80 },
      });
      await page.keyboard.type("logs prod");
      await page.keyboard.press("Enter");
      await expect(page.locator(`[data-testid="${field}"]`)).toHaveCount(0);
      await expect(page.locator(`[data-testid="${tab}"]`)).toContainText("logs prod");
      await expect(page.locator(`[data-testid="${tab}"]`)).toBeFocused();
    });

    test("F2 on a tab-group chip renames it in place", async ({ page }) => {
      mkdirSync(DIR, { recursive: true });
      const { group } = await boot(page, theme);
      const chip = `tab-group-chip-${group}`;
      await page.locator(`[data-testid="${chip}"]`).focus();
      await page.keyboard.press("F2");
      const field = `tab-group-rename-input-${group}`;
      await page.locator(`[data-testid="${field}"]`).waitFor();
      await settle(page);
      await expectInlineIn(page, chip, field);
      await page.screenshot({
        path: join(DIR, `chip-f2--${theme}.png`),
        clip: { x: 300, y: 0, width: 700, height: 80 },
      });
      await page.keyboard.press("Escape");
      await expect(page.locator(`[data-testid="${field}"]`)).toHaveCount(0);
      await expect(page.locator(`[data-testid="${chip}"]`)).toContainText("Staging");
    });
  });
}
