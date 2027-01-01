/**
 * #6898: update failures in the rendered app, for a usability review.
 *
 * - The update popup and Settings ▸ Updates after a download whose signature
 *   was refused: the plain "failed its signature check and was discarded.
 *   Nothing was installed." line, no "Download and install", the downloads
 *   page as the primary action, and an error toast without "Retry" that
 *   carries the "Open downloads page" its copy names (#9111).
 * - The popup after a dropped download: the line, and "Retry download" on
 *   both the popup and the toast (#9111).
 * - Settings ▸ Updates after a failed check: the reason in place (not in a
 *   tooltip), with "Check for updates" right under it and the raw reason under Details.
 *
 * Each state is screenshotted in Dark and Light to
 * `screens/update-failures/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

// This spec shows a failure toast on purpose: its shots show the failure toast of each app update failure (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;
const POPUP = "[data-testid=update-notification]";
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const UPDATES = `${SETTINGS_PANEL} [data-testid=update-settings]`;

/** A newer stable release this install updates in place. */
const IN_APP_UPDATE = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v0.2.0",
  releaseNotes: "- Faster reconnects\n- Fixed the SFTP upload stall",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

/** The backend's rejections (`AppUpdateError`, update_install.rs). */
const SIGNATURE_REFUSED = {
  kind: "signature",
  message: "The update download failed: Invalid signature",
};
const DOWNLOAD_DROPPED = {
  kind: "network",
  message:
    "The update download failed: `Download request failed with status: 503 Service Unavailable`",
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

async function boot(page: Page, scenario: VisualScenario): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

async function checkNow(page: Page): Promise<void> {
  await page.evaluate(() => window.__visual.store.getState().checkForUpdates(true));
  await settle(page);
}

async function openUpdatesSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "updates" });
  });
  await page.locator(UPDATES).waitFor();
  await settle(page);
}

async function shoot(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "update-failures", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`update failures ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

test("a refused signature says the file was discarded and offers only the downloads page", async ({
  page,
}, testInfo) => {
  await boot(page, {
    answers: { check_for_updates: IN_APP_UPDATE },
    rejects: { download_app_update: SIGNATURE_REFUSED },
  });
  await checkNow(page);
  const popup = page.locator(POPUP);
  await expect(popup).toBeVisible();
  await popup.locator("[data-testid=update-notification-install-download]").click();

  const line = page.locator("[data-testid=update-notification-install-error-summary]");
  await expect(line).toHaveText(
    "The downloaded update failed its signature check and was discarded. Nothing was installed. Use “Open downloads page”, and report this if it happens again."
  );
  await expect(popup.locator("[data-testid=update-notification-install-download]")).toHaveCount(0);
  await expect(popup.locator("[data-testid=update-notification-open-downloads]")).toHaveClass(
    /ui-btn--primary/
  );
  const toast = page.locator("[data-testid=update-notification-install-error-toast]");
  await expect(toast).toContainText("Couldn't verify the update");
  await expect(toast).not.toContainText("The update download failed");
  await expect(page.locator("[data-testid=update-notification-install-retry]")).toHaveCount(0);
  // The button the copy names is on the toast (#9111).
  await expect(page.locator("[data-testid=update-notification-install-open-downloads]")).toHaveText(
    "Open downloads page"
  );
  // The toast never covers the popup's actions.
  const popupBox = await popup.boundingBox();
  const toastBox = await toast.boundingBox();
  expect(popupBox && toastBox && toastBox.y + toastBox.height <= popupBox.y).toBe(true);
  await shoot(page, popup, "popup-signature", testInfo);
  await shoot(page, toast, "toast-signature", testInfo);

  await openUpdatesSettings(page);
  const updates = page.locator(UPDATES);
  await expect(updates.locator("[data-testid=update-install-error-summary]")).toContainText(
    "failed its signature check and was discarded"
  );
  await expect(updates.locator("[data-testid=update-install-download]")).toHaveCount(0);
  await updates.locator("[data-testid=update-install-error] summary").click();
  await expect(updates.locator("[data-testid=update-install-error-details]")).toHaveText(
    SIGNATURE_REFUSED.message
  );
  await shoot(page, updates, "settings-signature", testInfo);
});

test("a dropped download stays inline and popup and toast offer Retry download", async ({
  page,
}, testInfo) => {
  await boot(page, {
    answers: { check_for_updates: IN_APP_UPDATE },
    rejects: { download_app_update: DOWNLOAD_DROPPED },
  });
  await checkNow(page);
  const popup = page.locator(POPUP);
  await popup.locator("[data-testid=update-notification-install-download]").click();

  await expect(page.locator("[data-testid=update-notification-install-error-summary]")).toHaveText(
    "The download stopped before it finished. Nothing was installed. Check your connection, then use “Retry download”."
  );
  await expect(popup.locator("[data-testid=update-notification-install-download]")).toHaveText(
    "Retry download"
  );
  const toast = page.locator("[data-testid=update-notification-install-error-toast]");
  await expect(toast).toContainText("Couldn't download the update");
  await expect(page.locator("[data-testid=update-notification-install-retry]")).toHaveText(
    "Retry download"
  );
  await shoot(page, popup, "popup-network", testInfo);
  await shoot(page, toast, "toast-network", testInfo);
});

test("a failed check shows its reason in place with Check for updates", async ({
  page,
}, testInfo) => {
  await boot(page, {
    answers: {
      check_for_updates: {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "failed",
        failureReason:
          "Failed to reach GitHub API: error sending request for url (https://api.github.com/repos/armaxri/termiHub/releases/latest)",
      },
    },
  });
  await openUpdatesSettings(page);
  await checkNow(page);
  const updates = page.locator(UPDATES);
  await expect(updates.locator("[data-testid=update-latest-version]")).toHaveText("Check failed");
  await expect(updates.locator("[data-testid=update-latest-version]")).not.toHaveAttribute(
    "title",
    /.+/
  );
  await expect(updates.locator("[data-testid=update-check-error-summary]")).toHaveText(
    "Couldn't check for updates. Check your connection and try again."
  );
  await expect(updates.locator("[data-testid=update-check-now]")).toBeVisible();
  await shoot(page, updates, "settings-check-failed", testInfo);

  await updates.locator("[data-testid=update-check-error] summary").click();
  await expect(updates.locator("[data-testid=update-check-error-details]")).toContainText(
    "Failed to reach GitHub API"
  );
  await shoot(page, updates, "settings-check-failed-details", testInfo);
});
