/**
 * Settings ▸ Backup & restore ▸ Stored data (#6814), checked in the rendered app
 * at 1280×800: the section lists each kind of stored data with an action, and
 * the destructive ones ask first with a danger confirm that names what goes.
 * "Reset all settings to defaults" says what stays and offers "Back up first".
 *
 * Screenshots land in screens/stored-data/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "stored-data");
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const DIALOG = '[role="alertdialog"]';

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openStoredData(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = {
      credentialStore: { mode: "master_password", status: "unlocked" },
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const entry = (title: string, pinned: boolean) => ({
      dedupKey: `ssh:${title}:22`,
      title,
      connectionType: "ssh",
      config: { type: "ssh", config: { host: title, username: "admin", port: 22 } },
      firstUsed: 1000,
      lastUsed: 5000,
      useCount: 1,
      pinned,
      promoted: false,
    });
    const store = window.__visual.store as unknown as { setState(partial: unknown): void };
    store.setState({
      sessionHistory: [entry("prod-db", true), entry("staging", false), entry("build", false)],
    });
    void window.__visual.store.getState().openSettingsTab({ category: "backup" });
  });
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
  await page.locator("[data-testid=stored-data-settings]").scrollIntoViewIfNeeded();
  await settle(page);
}

test("the stored data section lists each kind with one action (#6814)", async ({ page }) => {
  await openStoredData(page);
  const section = page.locator("[data-testid=stored-data-settings]");
  for (const id of [
    "stored-data-session-history",
    "stored-data-network-history",
    "stored-data-ssh-host-keys",
    "stored-data-imported-confirmations",
    "stored-data-passwords",
    "stored-data-skipped-update",
  ]) {
    await expect(section.locator(`[data-testid=${id}]`), id).toBeVisible();
  }
  await expect(page.locator("[data-testid=stored-data-session-history-hint]")).toHaveText(
    "3 recorded sessions, 1 pinned."
  );
  await expect(page.locator("[data-testid=stored-data-passwords]")).toBeEnabled();
  await section.screenshot({ path: join(DIR, "section.png") });
});

test("Stored data says where termiHub keeps its data (#7140)", async ({ page }) => {
  await openStoredData(page);
  const row = page.locator("[data-testid=stored-data-location]");
  await expect(page.locator("[data-testid=stored-data-location-path]")).toHaveText(
    "/Users/you/Library/Application Support/com.termihub.app"
  );
  await expect(page.locator("[data-testid=stored-data-location-copy]")).toBeEnabled();
  await expect(page.locator("[data-testid=stored-data-location-reveal]")).toBeEnabled();
  await expect(page.locator("[data-testid=stored-data-location-files]")).toContainText(
    "settings.json"
  );
  await row.scrollIntoViewIfNeeded();
  await settle(page);
  await page
    .locator("[data-testid=stored-data-settings]")
    .screenshot({ path: join(DIR, "data-location.png") });
});

test("Delete all saved passwords asks first (#6814)", async ({ page }) => {
  await openStoredData(page);
  await page.locator("[data-testid=stored-data-passwords]").click();
  const dialog = page.locator(DIALOG);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Delete all saved passwords?");
  await expect(dialog).toContainText("the master password stay");
  await settle(page);
  await page.screenshot({ path: join(DIR, "passwords-confirm.png") });
  await page.locator("[data-testid=stored-data-passwords-confirm-cancel]").click();
  await expect(dialog).toHaveCount(0);
});

test("Reset all settings says what stays and offers Back up first (#6814)", async ({ page }) => {
  await openStoredData(page);
  await page.locator("[data-testid=stored-data-reset-settings]").scrollIntoViewIfNeeded();
  await page.locator("[data-testid=stored-data-reset-settings]").click();
  const dialog = page.locator(DIALOG);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Reset all settings to defaults?");
  await expect(dialog).toContainText("Connections, saved passwords, automations");
  await expect(
    page.locator("[data-testid=stored-data-reset-settings-confirm-alternate]")
  ).toHaveText("Back up first");
  await settle(page);
  await page.screenshot({ path: join(DIR, "reset-confirm.png") });

  await page.locator("[data-testid=stored-data-reset-settings-confirm-alternate]").click();
  await expect(
    page.locator("[data-testid=stored-data-reset-settings-confirm-confirm]")
  ).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(DIR, "reset-back-up-first.png") });
});
