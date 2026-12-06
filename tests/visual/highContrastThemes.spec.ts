/**
 * High contrast dark and High contrast light (#6569), checked in the rendered
 * app: the main window, a selected connection row, an open menu with a
 * highlighted item, a focused button and the Appearance settings page, in
 * both themes. Each check reads what the browser resolved (the root marker,
 * the focus ring width, the selected-row bar and outline), and the captures
 * land in screens/high-contrast/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { highContrastDarkTheme } from "../../src/themes/high-contrast-dark";
import { highContrastLightTheme } from "../../src/themes/high-contrast-light";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = [highContrastDarkTheme, highContrastLightTheme] as const;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const DIR = join(SCREENS, "high-contrast");

test.use({ viewport: { width: 1280, height: 800 } });

/** `#rrggbb` as the `rgb(r, g, b)` string getComputedStyle reports. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  // The theme is the saved setting, so Settings ▸ Appearance shows it too.
  await page.addInitScript((t) => {
    window.__VISUAL_SCENARIO__ = { settingsOverrides: { theme: t } };
  }, theme);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

for (const theme of THEMES) {
  test.describe(`${theme.name} (#6569)`, () => {
    test("the main window renders in the theme, marked high-contrast", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id);
      const contrast = await page.evaluate(() => document.documentElement.dataset.contrast);
      expect(contrast).toBe("high");
      const sidebarBg = await page
        .locator("[data-testid=sidebar]")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(sidebarBg).toBe(rgb(theme.colors.sidebarBg));
      const file = join(DIR, `${theme.id}-window.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`window (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("a selected connection row has the wide bar and a full outline", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id);
      const row = page.locator(".connection-tree__item").first();
      await row.waitFor();
      await row.click();
      await expect(row).toHaveClass(/connection-tree__item--selected/);
      // Hover the next row so the capture shows a hovered row too.
      await page.locator(".connection-tree__item").nth(1).hover();
      await settle(page);
      const { bg, shadow } = await row.evaluate((el) => ({
        bg: getComputedStyle(el).backgroundColor,
        shadow: getComputedStyle(el).boxShadow,
      }));
      expect(bg).toBe(rgb(theme.selection!.bg));
      expect(shadow).toContain(`${rgb(theme.selection!.indicator)} 4px 0px 0px 0px inset`);
      expect(shadow).toContain(`${rgb(theme.selection!.outline!)} 0px 0px 0px 2px inset`);
      const file = join(DIR, `${theme.id}-sidebar.png`);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`sidebar (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("a focused button shows the 3px focus ring", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      const button = page.locator(".terminal-view__toolbar-actions button").first();
      await button.waitFor();
      await button.focus();
      // Keyboard focus, so :focus-visible matches.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await settle(page);
      const focused = page.locator(":focus-visible");
      const ring = await focused.evaluate((el) => ({
        width: getComputedStyle(el).outlineWidth,
        color: getComputedStyle(el).outlineColor,
      }));
      expect(ring.width).toBe("3px");
      expect(ring.color).toBe(rgb(theme.colors.focusBorder));
      const file = join(DIR, `${theme.id}-toolbar-focus.png`);
      await page
        .locator(".terminal-view__toolbar")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`toolbar focus (${theme.id})`, {
        path: file,
        contentType: "image/png",
      });
    });

    test("a highlighted menu item is outlined, not only tinted", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      await page.getByRole("button", { name: "More terminal actions" }).click();
      const menu = page.locator(".ui-menu__content").first();
      await menu.waitFor();
      await page.keyboard.press("ArrowDown");
      const item = menu.locator(".ui-menu__item[data-highlighted]").first();
      await item.waitFor();
      await settle(page);
      const outline = await item.evaluate((el) => ({
        width: getComputedStyle(el).outlineWidth,
        style: getComputedStyle(el).outlineStyle,
      }));
      expect(outline.style).toBe("solid");
      expect(outline.width).toBe("3px");
      const file = join(DIR, `${theme.id}-menu.png`);
      await menu.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`menu (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("the Appearance page lists the theme with its swatches", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      await page.evaluate(() =>
        window.__visual.store.getState().openSettingsTab({ category: "appearance" })
      );
      await page.locator(SETTINGS_PANEL).waitFor();
      await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
      const select = page.locator("[data-testid=appearance-theme-select]");
      await expect(select).toContainText(theme.name);
      // Open the list: every theme shows its swatch strip.
      await select.click();
      const option = page.getByRole("option", { name: theme.name });
      await option.waitFor();
      await expect(option.locator("[data-testid=theme-swatch-strip]")).toHaveCount(1);
      await settle(page);
      const file = join(DIR, `${theme.id}-appearance.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`appearance (${theme.id})`, { path: file, contentType: "image/png" });
    });
  });
}
