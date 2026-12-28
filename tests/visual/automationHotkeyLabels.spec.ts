/**
 * #9776: an automation's hotkey is a shortcut like any other. The shortcuts
 * overlay ends with an "Automations" group listing it in the words every key
 * is written in (Option, the Mac order), found by a search for its keys, with
 * "Change" opening its editor. Renders the overlay at 800x600 with a Mac user
 * agent in dark and light and saves screenshots to
 * `test-results/screens/automation-hotkey-labels/`.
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

const DIR = join(SCREENS, "automation-hotkey-labels");
const id = (testId: string) => `[data-testid="${testId}"]`;
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko)";

test.use({ viewport: { width: 800, height: 600 }, userAgent: MAC_UA });

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      setState(state: Record<string, unknown>): void;
      getState(): Record<string, (open: boolean) => void>;
    };
    store.setState({
      automations: [
        {
          id: "hk-nginx",
          name: "Restart nginx",
          tags: [],
          steps: [],
          triggers: [{ kind: "hotkey", binding: "Shift+Alt+Cmd+K" }],
          createdAt: "",
          updatedAt: "",
        },
      ],
    });
    store.getState().setShortcutsOverlayOpen(true);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`the shortcuts overlay lists automation hotkeys in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    const overlay = page.locator(id("shortcuts-overlay"));
    await overlay.waitFor();
    const row = page.locator(id("shortcut-automation-row-hk-nginx"));
    await row.scrollIntoViewIfNeeded();
    await expect(row).toContainText("Restart nginx");
    await expect(row.locator("kbd")).toHaveText("Option+Shift+Cmd+K");
    await expect(page.locator(".shortcut-group__label").last()).toHaveText("Automations");
    // Fits the narrow window: name, key and Change on one visible row.
    const change = page.locator(id("shortcut-automation-change-hk-nginx"));
    await expect(change).toBeInViewport();

    await overlay.locator(`input${id("shortcuts-overlay-search")}`).fill("option shift cmd k");
    await expect(row).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await overlay.screenshot({ path: join(DIR, `overlay-${theme}.png`) });

    await change.click();
    await expect(overlay).toHaveCount(0);
    await expect(page.locator('input[id^="automation-trigger-binding-"]')).toHaveValue(
      "Option+Shift+Cmd+K"
    );
  });
}
