/**
 * A PuTTY import that goes through only in part (#7197), in the rendered app:
 * two of the three sessions cannot be saved and the one new host key is
 * skipped. The result is one failure toast, "Imported 1 of 3 connections into
 * Connections", naming the two that failed; their reasons are too long for one
 * line, so they sit behind "Details". Its main button is "Retry 2" (#9021),
 * with Undo for the saved one beside it and Show as the link. The host keys
 * say "Couldn't import 1 host key" (not "1 host keys") and name the key by
 * type, host and port, as the preview does. Both are screenshotted, the
 * details closed and open, for human review. Once the cause is gone, Retry
 * imports only the two that failed.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

// The shot shows the failure toasts of a partial import on purpose (#10070).
test.use({ failureToastInShots: true });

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
  // Retry leads (#9021): the primary button is the one after Undo.
  const retry = page.locator("[data-testid=connection-import-result-retry]");
  await expect(retry).toHaveText("Retry 2");
  await expect(page.locator("[data-testid=connection-import-result-undo]")).toBeVisible();
  await expect(page.locator("[data-testid=connection-import-result-show]")).toHaveText("Show");

  const keys = page.locator("[data-testid=import-host-keys-skipped-toast]");
  await expect(keys.locator("[data-title]")).toHaveText("Couldn't import 1 host key");
  await expect(keys).toContainText(
    "ED25519 key of 203.0.113.5:22 (the fingerprint no longer matches the preview)"
  );
  await expect(keys).not.toContainText("ssh-ed25519@22");
  await captureThemes(page, testInfo, "result");

  const details = page.locator("[data-testid=connection-import-result-toast-details]");
  await details.locator("summary").click();
  await expect(details.locator("li")).toHaveText([
    "web via socks: Couldn't write connections.json: the disk is full (os error 28)",
    "serial console: The connection file is read-only. Check its permissions and try again.",
  ]);
  await captureThemes(page, testInfo, "result-details");

  // The cause is fixed; Retry saves only the two that failed.
  await page.evaluate(() => {
    window.__VISUAL_SCENARIO__ = { ...window.__VISUAL_SCENARIO__, rejectSaves: {} };
    window.__VISUAL_INVOKED__ = [];
  });
  await retry.click();
  // The partial result is still leaving, so pick the new result: an undo offer,
  // the info toast every undo offer is (#9110).
  await expect(
    page.locator("[data-testid=connection-import-result-toast][data-type=info]")
  ).toContainText("Imported 2 connections into Connections");
  const saves = await page.evaluate(
    () => (window.__VISUAL_INVOKED__ ?? []).filter((c) => c === "save_connection").length
  );
  expect(saves).toBe(2);
});
