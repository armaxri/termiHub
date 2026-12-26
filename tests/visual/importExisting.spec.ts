/**
 * Re-importing from PuTTY (#6812), in the rendered app: a session that is
 * already in the target folder is marked "Already in this folder, skipped",
 * starts unticked, and the line above the list offers to import it again as a
 * copy. Importing the rest raises a result toast that names the folder and
 * offers Show and Undo. Both are screenshotted in every built-in theme for
 * human review.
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

/** The PuTTY preview's "bastion" session, imported once before. */
const SCENARIO: VisualScenario = {
  puttyImport: true,
  extraConnections: [
    {
      id: "bastion",
      name: "bastion",
      folderId: null,
      config: {
        type: "ssh",
        config: { host: "bastion.example.com", port: 22, username: "jump", authMethod: "key" },
      },
    },
  ],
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

/** Screenshot the page in every theme under `import-existing/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "import-existing", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("a PuTTY re-import skips the session already there and offers Show and Undo", async ({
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

  const present = page.locator("[data-testid=putty-import-present-putty-0]");
  await expect(present).toHaveText("Already in this folder, skipped");
  await expect(page.locator("[data-testid=putty-import-check-putty-0]")).toHaveAttribute(
    "data-state",
    "unchecked"
  );
  await expect(page.locator("[data-testid=putty-import-present]")).toContainText(
    "1 session already in this folder is skipped."
  );
  await expect(page.locator("[data-testid=putty-import-copy-all]")).toBeVisible();
  // The two other importable sessions are new; bastion is left out.
  await expect(page.locator("[data-testid=putty-import-submit]")).toHaveText("Import 2");
  await captureThemes(page, testInfo, "preview");

  await page.locator("[data-testid=putty-import-submit]").click();
  const toast = page.locator("[data-testid=connection-import-result-toast]");
  await expect(toast).toContainText("Imported 2 connections into Connections");
  // One undo look (#9110): Show is the link under the message, Undo the only
  // button; nothing sits in the decline slot.
  await expect(page.locator("[data-testid=connection-import-result-show]")).toHaveClass(
    /th-toast__link/
  );
  await expect(page.locator("[data-testid=connection-import-result-undo]")).toBeVisible();
  await expect(toast.locator("[data-cancel]")).toHaveCount(0);
  await captureThemes(page, testInfo, "result-toast");
});
