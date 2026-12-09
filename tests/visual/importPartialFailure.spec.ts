/**
 * A PuTTY import that goes through only in part (#7197), in the rendered app:
 * two of the three sessions cannot be saved and the one new host key is
 * skipped. The result is one failure toast, "Imported 1 of 3 connections into
 * Connections", naming the two that failed with Show and Undo for the saved
 * one; their reasons are too long for one line, so they sit behind "Details".
 * The host keys say "Couldn't import 1 host key" (not "1 host keys"). Both are
 * screenshotted, the details closed and open, for human review.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;

const SCENARIO: VisualScenario = {
  puttyImport: true,
  rejectSaves: {
    "web via socks": "Couldn't write connections.json: the disk is full (os error 28)",
    "serial console": "The connection file is read-only. Check its permissions and try again.",
  },
  answers: {
    import_putty_host_keys: {
      imported: 0,
      alreadyTrusted: 0,
      skipped: ["ssh-ed25519@22:203.0.113.5: the fingerprint no longer matches the preview"],
    },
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

/** Screenshot the page in each theme under `import-partial/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "import-partial", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("a partial PuTTY import says how many were imported and which failed", async ({
  page,
}, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    void (
      window.__visual.store.getState() as unknown as {
        openSettingsTab: (o: { category: string }) => void;
      }
    ).openSettingsTab({ category: "import" });
  });
  await page.locator("[data-testid=import-migration-putty-btn]").click();
  await page.locator("[data-testid=putty-import-list]").waitFor();
  await page.locator("[data-testid=putty-import-hostkeys-optin]").click();
  await expect(page.locator("[data-testid=putty-import-submit]")).toHaveText("Import 3");
  await page.locator("[data-testid=putty-import-submit]").click();
  await expect(page.locator("[data-testid=putty-import-dialog]")).toHaveCount(0);

  const result = page.locator("[data-testid=connection-import-result-toast]");
  await expect(result).toContainText("Imported 1 of 3 connections into Connections");
  await expect(result).toContainText("2 couldn't be saved: web via socks, serial console");
  await expect(page.locator("[data-testid=connection-import-result-show]")).toBeVisible();
  await expect(page.locator("[data-testid=connection-import-result-undo]")).toBeVisible();

  const keys = page.locator("[data-testid=import-host-keys-skipped-toast]");
  await expect(keys.locator("[data-title]")).toHaveText("Couldn't import 1 host key");
  await expect(keys).toContainText("the fingerprint no longer matches the preview");
  await captureThemes(page, testInfo, "result");

  const details = page.locator("[data-testid=connection-import-result-toast-details]");
  await details.locator("summary").click();
  await expect(details.locator("li")).toHaveText([
    "web via socks: Couldn't write connections.json: the disk is full (os error 28)",
    "serial console: The connection file is read-only. Check its permissions and try again.",
  ]);
  await captureThemes(page, testInfo, "result-details");
});
