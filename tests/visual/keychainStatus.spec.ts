/**
 * #7074: when the OS keychain can't be reached, the status bar says so. The
 * keychain indicator reads "Keychain unavailable" with the amber attention dot
 * (#6901), its accessible name says saved passwords can't be read or saved,
 * and a click opens Settings ▸ Passwords, where the notice and "Use Master
 * password instead" are. A working keychain keeps the static "Keychain" label.
 *
 * Status bar at 800x600 and 1280x800, Dark and Light, to
 * `screens/keychain-status/`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const THEMES = ["dark", "light"] as const;
const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;
const INDICATOR = "[data-testid=credential-store-indicator]";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, status: "unavailable" | "unlocked"): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { credentialStore: { mode: "os_keychain", status } } as VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.locator(INDICATOR).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function shootBar(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      const indicator = page.locator(INDICATOR);
      await expect(indicator).toBeVisible();
      // The whole indicator fits inside the window at both sizes.
      const box = await indicator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
      const file = join(
        SCREENS,
        "keychain-status",
        `${name}-${size.width}x${size.height}-${theme}.png`
      );
      await page
        .locator("[data-testid=status-bar]")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`keychain ${name} ${size.width}x${size.height} (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  }
}

test("an unreachable keychain says so in the status bar and opens Passwords", async ({
  page,
}, testInfo) => {
  await boot(page, "unavailable");

  const indicator = page.locator(INDICATOR);
  await expect(indicator).toHaveText("Keychain unavailable");
  await expect(indicator).toHaveAttribute("data-state", "unavailable");
  await expect(indicator).toHaveAttribute("aria-label", /saved passwords can't be read or saved/);
  await expect(page.locator("[data-testid=credential-store-indicator-dot]")).toHaveClass(
    /status-dot--notice/
  );
  await shootBar(page, "unavailable", testInfo);

  await indicator.click();
  await expect(page.locator("[data-testid=os-keychain-unavailable]")).toBeVisible();
});

test("a working keychain keeps the static Keychain label", async ({ page }, testInfo) => {
  await boot(page, "unlocked");

  const indicator = page.locator(INDICATOR);
  await expect(indicator).toHaveText("Keychain");
  await expect(indicator).toHaveAttribute("data-state", "available");
  await expect(page.locator("[data-testid=credential-store-indicator-dot]")).toHaveCount(0);
  await shootBar(page, "available", testInfo);
});
