/**
 * #6930: on macOS the remote desktop toolbar says what ⌘ sends ("⌘ = Ctrl" by
 * default) and offers Send Windows key, and Settings → Keyboard holds the
 * choice. Renders the real toolbar and settings panel
 * (harness/remote-desktop-command-key.html) with a Mac user agent in dark and
 * light, and saves screenshots to `test-results/screens/remote-desktop-command-key/`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "remote-desktop-command-key");
const id = (testId: string) => `[data-testid="${testId}"]`;
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko)";

test.use({ viewport: { width: 940, height: 900 }, userAgent: MAC_UA });

for (const theme of ["dark", "light"] as const) {
  test(`the toolbar hint and the setting show the ⌘ mapping in ${theme}`, async ({ page }) => {
    await page.goto(`/tests/visual/harness/remote-desktop-command-key.html?theme=${theme}`);
    const ctrl = page.locator(id("rd-command-key-ctrl"));
    const meta = page.locator(id("rd-command-key-meta"));
    await expect(ctrl.locator(id("remote-desktop-command-hint"))).toHaveText("⌘ = Ctrl");
    await expect(ctrl.locator(id("remote-desktop-windows-key"))).toBeVisible();
    await expect(meta.locator(id("remote-desktop-command-hint"))).toHaveText("⌘ = Windows key");
    await expect(meta.locator(id("remote-desktop-windows-key"))).toHaveCount(0);

    const setting = page.locator(id("keyboard-settings-remote-command-key"));
    await expect(setting).toBeVisible();
    await expect(setting).toContainText("Ctrl");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    // The hint stays on one line inside its toolbar.
    for (const strip of [ctrl, meta]) {
      const hint = strip.locator(id("remote-desktop-release-hint"));
      const box = await hint.boundingBox();
      expect(box?.height ?? 0).toBeLessThan(30);
    }

    await ctrl.screenshot({ path: join(DIR, `toolbar-ctrl-${theme}.png`) });
    await meta.screenshot({ path: join(DIR, `toolbar-windows-key-${theme}.png`) });
    await page
      .locator(`${id("rd-command-key-settings")} .settings-form`)
      .first()
      .screenshot({ path: join(DIR, `setting-${theme}.png`) });
  });
}
