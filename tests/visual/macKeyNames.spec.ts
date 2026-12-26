/**
 * #9144: on macOS every key is written as the Mac menu bar writes it: the alt
 * key is Option, and modifiers come in the order Ctrl, Option, Shift, Cmd
 * (⌃⌥⇧⌘). Renders Settings → Keyboard and the shortcuts overlay with a Mac
 * user agent in dark and light, checks the key texts and that a search for
 * "option" finds those rows, and saves screenshots to
 * `test-results/screens/mac-key-names/`.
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

const DIR = join(SCREENS, "mac-key-names");
const id = (testId: string) => `[data-testid="${testId}"]`;
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko)";

test.use({ viewport: { width: 1280, height: 800 }, userAgent: MAC_UA });

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

for (const theme of ["dark", "light"] as const) {
  test(`Settings → Keyboard writes Option and the Mac order in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    await page.evaluate(() => {
      const state = window.__visual.store.getState() as unknown as {
        openSettingsTab(target: { category: string }): void;
      };
      state.openSettingsTab({ category: "keyboard" });
    });
    const search = page.locator(id("keyboard-settings-search"));
    await search.waitFor();
    await search.fill("option");
    await expect(page.locator(id("keybinding-keys-close-panel"))).toHaveText("Option+Cmd+W");
    await expect(page.locator(id("keybinding-keys-grow-panel-width"))).toHaveCount(0);
    await search.fill("panel");
    await expect(page.locator(id("keybinding-keys-close-panel"))).toHaveText("Option+Cmd+W");
    await expect(page.locator(id("keybinding-keys-grow-panel-width"))).toHaveText("Ctrl+Cmd+Right");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: join(DIR, `keyboard-${theme}.png`) });
  });

  test(`the shortcuts overlay writes Option and the Mac order in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    await page.evaluate(() => {
      const state = window.__visual.store.getState() as unknown as Record<
        string,
        (open: boolean) => void
      >;
      state.setShortcutsOverlayOpen(true);
    });
    const overlay = page.locator(id("shortcuts-overlay"));
    await overlay.waitFor();
    await overlay.locator(`input${id("shortcuts-overlay-search")}`).fill("option");
    await expect(page.locator(`${id("shortcut-row-close-panel")} kbd`)).toHaveText("Option+Cmd+W");
    await expect(page.locator(`${id("shortcut-row-move-tab-to-panel-left")} kbd`)).toHaveText(
      "Option+Shift+Cmd+Left"
    );
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await overlay.screenshot({ path: join(DIR, `overlay-${theme}.png`) });
  });
}
