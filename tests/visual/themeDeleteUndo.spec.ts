/**
 * Custom theme delete through the shared delete flow (#7940), in the rendered
 * app: Settings ▸ Appearance asks with the same wording as every list of saved
 * items ("Delete theme “Ocean”?", "Don't ask again") and offers Undo in the
 * shared toast. The harness does not apply settings saves, so switching away
 * from the active theme and Undo restoring it are covered by
 * `AppearanceSettings.delete.test.tsx`. Both screens are kept for review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

const SCENARIO: VisualScenario = {
  settingsOverrides: {
    theme: "custom:ocean",
    customThemes: [
      {
        id: "ocean",
        name: "Ocean",
        colorScheme: "dark",
        baseTheme: "dark",
        colors: {},
      },
    ],
  },
};

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

test("a custom theme deletes through the shared confirm and Undo toast", async ({
  page,
}, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "appearance" });
  });
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
  await settle(page);

  const remove = page.locator(`${SETTINGS_PANEL} [data-testid=appearance-theme-delete]`);
  await remove.click();
  const dialog = page.locator("[data-testid=confirm-delete-dialog]");
  await expect(dialog).toContainText("Delete theme “Ocean”?");
  await expect(dialog).toContainText("You can undo it right after.");
  await expect(page.locator("[data-testid=confirm-delete-dont-ask-again]")).toBeVisible();
  const dialogShot = join(SCREENS, "theme-delete-undo", "confirm.png");
  await page.screenshot({ path: dialogShot });
  await testInfo.attach("theme delete confirm", { path: dialogShot, contentType: "image/png" });

  await page.locator("[data-testid=confirm-delete-confirm]").click();
  await expect(dialog).toHaveCount(0);
  const toast = page.locator("[data-testid=theme-delete-undo-toast]");
  await expect(toast).toContainText("Deleted theme “Ocean”");
  const toastShot = join(SCREENS, "theme-delete-undo", "toast.png");
  await page.screenshot({ path: toastShot });
  await testInfo.attach("theme delete undo toast", { path: toastShot, contentType: "image/png" });
  await expect(page.locator("[data-testid=theme-delete-undo-toast-undo]")).toBeVisible();
});
