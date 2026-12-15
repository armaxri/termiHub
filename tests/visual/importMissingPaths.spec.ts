/**
 * Sessions imported from another computer (#7196), in the rendered app: a
 * PuTTY `.reg` export whose key files and COM port are not on this computer.
 * Each row notes what is missing, the line above the list offers "Look for
 * them in…", and picking a folder re-points the key files found there in one
 * go. Importing stays possible throughout. Screenshotted in every built-in
 * theme for human review.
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

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

const REG_FILE = "/Users/visual/Downloads/putty-sessions.reg";
const KEY_FOLDER = "/Users/visual/keys";

const SCENARIO: VisualScenario = {
  puttyImport: true,
  puttyImportMissing: true,
  openFile: { path: REG_FILE, text: "" },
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

/** Screenshot the page in every theme under `import-missing-paths/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "import-missing-paths", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("a PuTTY import from another computer notes missing key files and finds them in a folder", async ({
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
  await page.locator("[data-testid=putty-import-choose-file]").click();
  await page.locator("[data-testid=putty-import-list]").waitFor();

  await expect(page.locator("[data-testid=putty-import-missing-putty-0]")).toHaveText(
    "Key file jump.ppk isn't on this computer. Copy it here, then set the key path after import."
  );
  await expect(page.locator("[data-testid=putty-import-missing-putty-3]")).toContainText(
    "Serial port COM3 isn't on this computer."
  );
  await expect(page.locator("[data-testid=putty-import-missing-keys]")).toContainText(
    "3 sessions use key files from a folder that isn't on this computer:"
  );
  // The folder on its own line, cut in its middle like the source path, the
  // whole path in its tooltip once it is cut (#7622).
  const folderLine = page.locator("[data-testid=putty-import-missing-keys-folder]");
  await expect(folderLine).toHaveText("C:\\Users\\visual\\.ssh");
  await expect(folderLine.locator(".ui-truncate")).toHaveCount(1);
  // The notes are warnings: every session can still be imported.
  await expect(page.locator("[data-testid=putty-import-submit]")).toHaveText("Import 4");
  await captureThemes(page, testInfo, "preview");

  await page.evaluate((folder) => {
    window.__VISUAL_SCENARIO__ = {
      ...window.__VISUAL_SCENARIO__,
      openFile: { path: folder, text: "" },
    };
  }, KEY_FOLDER);
  await page.locator("[data-testid=putty-import-look-for-keys]").click();
  await expect(page.locator("[data-testid=putty-import-look-for-keys-status]")).toContainText(
    `Found 2 key files in ${KEY_FOLDER}.`
  );
  await expect(page.locator("[data-testid=putty-import-missing-putty-0]")).toHaveCount(0);
  await expect(page.locator("[data-testid=putty-import-missing-putty-1]")).toHaveCount(0);
  await expect(page.locator("[data-testid=putty-import-missing-putty-2]")).toBeVisible();
  await expect(page.locator("[data-testid=putty-import-missing-keys]")).toContainText(
    "1 session uses key files from a folder that isn't on this computer:"
  );
  await expect(folderLine).toHaveText("C:\\Users\\visual\\.ssh");
  await expect(page.locator("[data-testid=putty-import-submit]")).toHaveText("Import 4");
  await captureThemes(page, testInfo, "after-look-for-keys");
});
