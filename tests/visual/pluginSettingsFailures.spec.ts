/**
 * #9951: Settings ▸ Plugins ▸ Installed plugins when a plugin's settings can't
 * be read or saved, at the smallest supported window (800x600).
 *
 * - A failed read shows the failure callout with its reason and Retry in place
 *   of the form, so the schema defaults are never shown as the saved values
 *   and nothing can be saved over the stored ones.
 * - A failed save shows "Not saved" where "Saved" shows, and the reason with
 *   Retry on the card.
 *
 * Each state is screenshotted in Dark and Light to `screens/plugin-settings-failures/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 800, height: 600 } });

/** One installed plugin that declares a setting. */
const PLUGINS = [
  {
    manifest: {
      id: "kube-exec",
      name: "Kubernetes Exec",
      version: "1.0.0",
      author: "Visual",
      description: "Open a shell in a Kubernetes pod.",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["linux", "macos", "windows"],
      permissions: ["settings"],
      extensions: {},
      settings: {
        namespace: { type: "string", default: "default", description: "Namespace to open in" },
      },
    },
    state: "active",
    installedAt: Date.parse("2026-10-01T12:00:00Z"),
  },
];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openPluginSettings(page: Page, scenario: VisualScenario): Promise<Locator> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(async () => {
    await window.__visual.store.getState().loadPlugins();
    void (
      window.__visual.store.getState() as unknown as {
        openSettingsTab(target: { category: string }): void;
      }
    ).openSettingsTab({ category: "plugins" });
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const card = page.locator("[data-testid=plugin-settings-kube-exec]");
  await card.waitFor();
  return card;
}

async function shoot(page: Page, target: Locator, name: string, testInfo: TestInfo) {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "plugin-settings-failures", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`plugin settings ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

test("a failed read shows the failure with Retry and no form", async ({ page }, testInfo) => {
  const card = await openPluginSettings(page, {
    answers: { list_plugins: PLUGINS },
    rejects: { get_plugin_settings: "the settings file is locked by another process" },
  });
  const error = page.locator("[data-testid=plugin-settings-read-error-kube-exec]");
  await expect(error).toContainText("Couldn't read the saved settings");
  await expect(error).toContainText("The settings file is locked by another process");
  await expect(page.locator("[data-testid=plugin-settings-read-retry-kube-exec]")).toBeVisible();
  await expect(card.locator("[data-testid=field-namespace]")).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await shoot(page, card, "read-failed", testInfo);
});

test("a failed save says Not saved on the card with Retry", async ({ page }, testInfo) => {
  const card = await openPluginSettings(page, {
    answers: { list_plugins: PLUGINS, get_plugin_settings: { namespace: "default" } },
    rejects: { update_plugin_settings: "the disk is full" },
  });
  await card.locator("[data-testid=field-namespace]").fill("kube-system");
  const error = page.locator("[data-testid=plugin-settings-save-error-kube-exec]");
  await expect(error).toContainText("Couldn't save the last change. The disk is full");
  await expect(card.locator("[data-testid=settings-not-saved-mark]")).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await shoot(page, card, "save-failed", testInfo);
});
