/**
 * #6899: the status-bar update chip and the update popup follow the update.
 *
 * Chip states, each screenshotted with the status bar around it:
 * - available: "Update v0.2.0" with an amber dot (red for a security update);
 * - skipped: a neutral "Skipped v0.2.0"; a click opens Settings ▸ Updates;
 * - downloading: "Downloading 42%";
 * - ready: "Restart to update" in the accent colour; a click re-opens the
 *   popup with its explicit Restart button, never restarts by itself.
 *
 * Popup states: normal, security, in-app downloading and ready to restart, plus
 * the "Skipped v0.2.0 · Undo" toast. Dark and Light, to
 * `screens/update-state/`.
 *
 * #8575, at 800x600 in all four themes: the release notes rendered as text
 * (popup and Settings ▸ Updates, one view), the ready popup with its own title
 * and no Skip, Settings ▸ Updates "Up to date" after a stamped check, and no
 * popup on top of Settings ▸ Updates.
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
/** #8575: the states checked at 800x600 in every theme. */
const ALL_THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"] as const;
const SMALL = { width: 800, height: 600 };
const UPDATES = ".settings-panel:not(.settings-panel--hidden) [data-testid=update-settings]";

/** A GitHub-generated release body, as the feed sends it. */
const GITHUB_NOTES = [
  "<!-- Release notes generated using configuration in .github/release.yml -->",
  "## What's Changed",
  "### Features",
  "* feat(ssh): faster reconnects by @someone in https://github.com/armaxri/termiHub/pull/8100",
  "* fix(ui): keep `~/.ssh` paths readable by @other in https://github.com/armaxri/termiHub/pull/8101",
  "",
  "**Full Changelog**: https://github.com/armaxri/termiHub/compare/v0.1.0...v0.2.0",
].join("\n");
const CHIP = "[data-testid=update-indicator]";
const POPUP = "[data-testid=update-notification]";
const STATUS_BAR = "[data-testid=status-bar]";

/** A release build, so the chip shows the update alone (no develop badge). */
const RELEASE_APP_INFO = {
  version: "0.1.0",
  gitHash: "visual",
  isDev: false,
  buildBranch: "main",
};

const UPDATE = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v0.2.0",
  releaseNotes: "- Faster reconnects",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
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

async function boot(page: Page, scenario: VisualScenario, update = UPDATE): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      ...scenario,
      answers: { get_app_info: RELEASE_APP_INFO, check_for_updates: update, ...scenario.answers },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.store.getState().checkForUpdates(true));
  await settle(page);
}

/** Put the in-app install into `phase` (the download itself is the backend's). */
async function setInstall(
  page: Page,
  phase: "downloading" | "ready",
  downloaded: number
): Promise<void> {
  await page.evaluate(
    ([p, d]) => {
      const store = window.__visual.store as unknown as { setState(partial: unknown): void };
      store.setState({
        appUpdateInstall: { phase: p, version: "0.2.0", downloaded: d, total: 100 },
      });
    },
    [phase, downloaded] as const
  );
  await settle(page);
}

async function shoot(
  page: Page,
  target: Locator,
  name: string,
  testInfo: TestInfo,
  themes: readonly string[] = THEMES
) {
  for (const theme of themes) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "update-state", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`update state ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

/** The right end of the status bar, where the chip sits. */
function chipArea(page: Page): Locator {
  return page.locator(STATUS_BAR);
}

test("the chip and popup follow an in-app update to Restart to update", async ({
  page,
}, testInfo) => {
  await boot(page, {});
  const chip = page.locator(CHIP);
  await expect(chip).toHaveText("Update v0.2.0");
  await expect(chip.locator("[data-testid=update-indicator-dot]")).toBeVisible();
  await expect(page.locator(POPUP)).toBeVisible();
  await shoot(page, chipArea(page), "chip-available", testInfo);
  await shoot(page, page.locator(POPUP), "popup-available", testInfo);

  await setInstall(page, "downloading", 42);
  await expect(chip).toHaveText("Downloading 42%");
  await expect(page.locator("[data-testid=update-notification-install-progress]")).toBeVisible();
  // The updater can't cancel a download, so there is no Skip meanwhile (#8575).
  await expect(page.locator("[data-testid=update-notification-skip]")).toHaveCount(0);
  // No second, manual install of the same version meanwhile (#9111).
  await expect(page.locator("[data-testid=update-notification-open-downloads]")).toHaveCount(0);
  await shoot(page, chipArea(page), "chip-downloading", testInfo);
  await shoot(page, page.locator(POPUP), "popup-downloading", testInfo);

  await setInstall(page, "ready", 100);
  await expect(chip).toHaveText("Restart to update");
  await expect(chip).toHaveAttribute("data-state", "ready");
  await expect(page.locator("[data-testid=update-notification-install-restart]")).toBeVisible();
  // Its own title and only Restart or Later (#8575).
  await expect(page.locator("#update-notification-title")).toHaveText(
    "termiHub v0.2.0 is ready to install"
  );
  await expect(page.locator("[data-testid=update-notification-skip]")).toHaveCount(0);
  await expect(page.locator("[data-testid=update-notification-open-downloads]")).toHaveCount(0);
  await expect(page.locator("[data-testid=update-notification-later]")).toBeVisible();
  await shoot(page, chipArea(page), "chip-ready", testInfo);
  await shoot(page, page.locator(POPUP), "popup-ready", testInfo);

  // With the popup dismissed, the chip still says only a restart is left, and
  // a click brings the popup back with its explicit Restart button: the chip
  // itself never restarts (that would close the user's sessions).
  await page.locator("[data-testid=update-notification-close]").click();
  await expect(page.locator(POPUP)).toHaveCount(0);
  await expect(chip).toHaveText("Restart to update");
  await expect(chip).toHaveAttribute(
    "data-tooltip",
    "termiHub v0.2.0 is downloaded and verified — click to review and restart"
  );
  await chip.click();
  await expect(page.locator(POPUP)).toBeVisible();
  await expect(page.locator("[data-testid=update-notification-install-restart]")).toBeVisible();
  await expect(chip).toHaveText("Restart to update");
});

test("a security update keeps its red dot and has no skip", async ({ page }, testInfo) => {
  await boot(page, {}, { ...UPDATE, isSecurity: true, installMethod: "releasePage" });
  await expect(page.locator(POPUP)).toContainText("Security update");
  await expect(page.locator("[data-testid=update-notification-skip]")).toHaveCount(0);
  await shoot(page, chipArea(page), "chip-security", testInfo);
  await shoot(page, page.locator(POPUP), "popup-security", testInfo);
});

test("skipping raises a Skipped · Undo toast and hides the popup", async ({ page }, testInfo) => {
  await boot(page, {});
  await page.locator("[data-testid=update-notification-skip]").click();
  const toast = page.locator("[data-testid=update-skip-toast]");
  await expect(toast).toContainText("Skipped v0.2.0");
  await expect(page.locator("[data-testid=update-skip-toast-undo]")).toBeVisible();
  await expect(page.locator(POPUP)).toHaveCount(0);
  await shoot(page, toast, "toast-skipped", testInfo);
});

test("a skipped version shows a neutral chip that opens Settings ▸ Updates", async ({
  page,
}, testInfo) => {
  await boot(page, {
    settingsOverrides: { updates: { autoCheck: true, skippedVersion: "0.2.0" } },
  });
  const chip = page.locator(CHIP);
  await expect(chip).toHaveText("Skipped v0.2.0");
  await expect(chip).toHaveAttribute("data-tooltip", "v0.2.0 skipped — click to review");
  await expect(chip.locator("[data-testid=update-indicator-dot]")).toHaveCount(0);
  await expect(page.locator(POPUP)).toHaveCount(0);
  await shoot(page, chipArea(page), "chip-skipped", testInfo);

  await chip.click();
  const updates = page.locator(
    ".settings-panel:not(.settings-panel--hidden) [data-testid=update-settings]"
  );
  await expect(updates).toBeVisible();
  // The button says what it does: the skipped update is offered again (#9111).
  await expect(updates.locator("[data-testid=update-clear-skipped]")).toHaveText("Offer again");
});

test.describe("#8575 at 800x600", () => {
  test.use({ viewport: SMALL });

  test("the popup's notes render as text and the ready popup has its own actions", async ({
    page,
  }, testInfo) => {
    await boot(page, {}, { ...UPDATE, releaseNotes: GITHUB_NOTES });
    await page.locator("[data-testid=update-notification-whats-new]").click();
    const notes = page.locator("[data-testid=update-notification-notes]");
    await expect(notes.getByRole("heading", { name: "What's Changed" })).toBeVisible();
    await expect(
      notes.getByRole("link", { name: "#8100 (opens in browser)", exact: true })
    ).toBeVisible();
    await expect(notes).not.toContainText("##");
    await expect(notes).not.toContainText("@someone");
    await expect(notes).not.toContainText("https://");
    await shoot(page, page.locator(POPUP), "small-popup-notes", testInfo, ALL_THEMES);

    await page.locator("[data-testid=update-notification-whats-new]").click();
    await setInstall(page, "ready", 100);
    await expect(page.locator("#update-notification-title")).toHaveText(
      "termiHub v0.2.0 is ready to install"
    );
    await shoot(page, page.locator(POPUP), "small-popup-ready", testInfo, ALL_THEMES);
  });

  test("Settings ▸ Updates shows the same notes, and no popup covers it", async ({
    page,
  }, testInfo) => {
    await boot(page, {}, { ...UPDATE, releaseNotes: GITHUB_NOTES });
    await expect(page.locator(POPUP)).toBeVisible();
    await page.evaluate(() => {
      void window.__visual.store.getState().openSettingsTab({ category: "updates" });
    });
    const updates = page.locator(UPDATES);
    await expect(updates).toBeVisible();
    await expect(page.locator(POPUP)).toHaveCount(0);

    await updates.locator("[data-testid=update-whats-new]").click();
    const notes = updates.locator("[data-testid=update-whats-new-notes]");
    await expect(
      notes.getByRole("link", { name: "#8100 (opens in browser)", exact: true })
    ).toBeVisible();
    await expect(notes).not.toContainText("##");
    await shoot(page, updates, "small-settings-notes", testInfo, ALL_THEMES);
  });

  test("Settings ▸ Updates says Up to date after a stamped check", async ({ page }, testInfo) => {
    await boot(
      page,
      {},
      {
        ...UPDATE,
        available: false,
        latestVersion: "0.1.0",
        releaseNotes: "",
        outcome: "upToDate",
      }
    );
    await page.evaluate(() => {
      void window.__visual.store.getState().openSettingsTab({ category: "updates" });
    });
    const updates = page.locator(UPDATES);
    await expect(updates.locator("[data-testid=update-latest-version]")).toHaveText("Up to date");
    await expect(updates.locator("[data-testid=update-last-checked]")).not.toHaveText("Never");
    await shoot(page, updates, "small-settings-up-to-date", testInfo, ALL_THEMES);
  });
});
