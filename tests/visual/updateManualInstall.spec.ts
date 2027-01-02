/**
 * #7040: Settings ▸ Updates when the update found can't be installed in place,
 * for a usability review.
 *
 * - No updater key (the product run's `no-key` surface, v99.0.0): the dot reads
 *   "v99.0.0 available", one line says why there is no "Download and install",
 *   what to do and that connections and settings are kept, and "What's new"
 *   links the release notes. The build date and "Last checked" share one format.
 * - An in-app install the backend refused as `unavailable` (#6898): the
 *   downloads page becomes the primary action and the same hint appears.
 * - A develop build: "New build available:" and the develop wording.
 *
 * Each state is screenshotted in Dark and Light to `screens/update-manual/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const UPDATES = `${SETTINGS_PANEL} [data-testid=update-settings]`;

/** A release build, committed at a known time, so the build date row reads. */
const RELEASE_APP_INFO = {
  version: "0.1.0",
  gitHash: "visual",
  isDev: false,
  buildBranch: "main",
  buildCommitTime: "2026-12-08T23:12:00Z",
};

/** What the `no-key` product-run surface found. */
const NO_KEY_UPDATE = {
  available: true,
  latestVersion: "99.0.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v99.0.0",
  releaseNotes: "- Faster reconnects",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "releasePage",
  releasePageReason: "noUpdaterKey",
};

const HINT =
  "This build isn't signed for in-app updates, so it can't install them itself. Download v99.0.0 and install it over this one. Your connections and settings are kept.";

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function bootOnUpdates(page: Page, scenario: VisualScenario): Promise<Locator> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      ...scenario,
      settingsOverrides: { updates: { autoCheck: false, lastCheckTime: "2026-12-09T00:14:18Z" } },
      answers: { get_app_info: RELEASE_APP_INFO, ...scenario.answers },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "updates" });
  });
  await page.locator(UPDATES).waitFor();
  await page.evaluate(() => window.__visual.store.getState().checkForUpdates(true));
  // The check's own popup would cover the page under review.
  await page.evaluate(() => window.__visual.store.getState().dismissUpdateNotification());
  await settle(page);
  return page.locator(UPDATES);
}

async function shoot(page: Page, target: Locator, name: string, testInfo: TestInfo): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "update-manual", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`update manual install ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

/** The calendar part of a "Dec 9, 2026, 1:14 AM"-style time: month word first. */
const ONE_FORMAT = /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s?[AP]M$/;

test("no updater key: says why, what to do and that settings are kept", async ({
  page,
}, testInfo) => {
  const updates = await bootOnUpdates(page, { answers: { check_for_updates: NO_KEY_UPDATE } });
  await expect(updates.locator("[data-testid=update-latest-version]")).toHaveText("v99.0.0");
  await expect(updates.locator("[data-testid=update-latest-version-label]")).toHaveText(
    "available"
  );
  await expect(updates.locator("[data-testid=update-install-download]")).toHaveCount(0);
  await expect(updates.locator("[data-testid=update-open-downloads]")).toHaveClass(
    /ui-btn--primary/
  );
  await expect(updates.locator("[data-testid=update-install-hint]")).toHaveText(HINT);
  await expect(updates.locator("[data-testid=update-whats-new]")).toHaveText(
    "What's new in v99.0.0"
  );
  // The build date and Last checked read in the one format, side by side.
  const buildDate = (await updates.locator("[data-testid=update-build-date]").innerText()).trim();
  const lastChecked = (
    await updates.locator("[data-testid=update-last-checked]").innerText()
  ).trim();
  expect(buildDate).toMatch(ONE_FORMAT);
  expect(lastChecked).toMatch(ONE_FORMAT);
  await shoot(page, updates, "settings-no-key", testInfo);
});

test.describe("a refused in-app update", () => {
  // The refused download raises its failure toast on purpose, beside the hint (#10070).
  test.use({ failureToastInShots: true });

  test("an `unavailable` refusal falls back to the downloads page with the hint", async ({
    page,
  }, testInfo) => {
    const updates = await bootOnUpdates(page, {
      answers: {
        check_for_updates: {
          ...NO_KEY_UPDATE,
          installMethod: "inApp",
          releasePageReason: undefined,
        },
      },
      rejects: {
        download_app_update: {
          kind: "unavailable",
          message: "In-app update is not available: this install type has no in-app update",
        },
      },
    });
    await updates.locator("[data-testid=update-install-download]").click();
    await expect(updates.locator("[data-testid=update-install-download]")).toHaveCount(0);
    await expect(updates.locator("[data-testid=update-open-downloads]")).toHaveClass(
      /ui-btn--primary/
    );
    await expect(updates.locator("[data-testid=update-install-hint]")).toHaveText(
      "This build can't install updates itself. Download v99.0.0 and install it over this one. Your connections and settings are kept."
    );
    await shoot(page, updates, "settings-unavailable", testInfo);
  });
});

test("a develop build labels the dot and uses the develop wording", async ({ page }, testInfo) => {
  const updates = await bootOnUpdates(page, {
    answers: {
      get_app_info: { ...RELEASE_APP_INFO, buildBranch: "develop", isDev: true },
      check_for_updates: {
        ...NO_KEY_UPDATE,
        channel: "develop",
        latestVersion: "0e3504c",
        buildCommit: "0e3504c",
        buildPublishedAt: "2026-12-09T00:10:00Z",
        releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/dev-develop-latest",
        releasePageReason: "notStableChannel",
      },
    },
  });
  await expect(updates).toContainText("New build available:");
  await expect(updates.locator("[data-testid=update-latest-version]")).toHaveText(
    /^built .+ from 0e3504c$/
  );
  await expect(updates.locator("[data-testid=update-install-hint]")).toHaveText(
    "Develop builds don't install updates themselves. Download the newer build and install it over this one. Your connections and settings are kept."
  );
  await shoot(page, updates, "settings-develop", testInfo);
});
