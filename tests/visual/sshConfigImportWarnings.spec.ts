/**
 * The `~/.ssh/config` bulk import preview with warnings (#7820), in the
 * rendered app: two ProxyCommand hosts termiHub can't run start unticked, the
 * line under the summary says why, and each warned row shows its warnings. A
 * translated `nc -X` host (#7857) starts ticked and shows its proxy. "Select all" ticks
 * only the other hosts. Screenshotted in every built-in theme for human review.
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

const SCENARIO: VisualScenario = { sshConfigImport: true };

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Screenshot the page in every theme under `ssh-config-import/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "ssh-config-import", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("the ~/.ssh/config preview explains and holds back ProxyCommand hosts", async ({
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
  await page.locator("[data-testid=import-migration-ssh-config-btn]").click();
  await page.locator("[data-testid=bulk-ssh-import-list]").waitFor();

  await expect(page.locator("[data-testid=bulk-ssh-import-held-back]")).toContainText(
    "2 hosts use a ProxyCommand termiHub can't run and are not selected"
  );
  await expect(page.locator("[data-testid=ssh-config-import-warnings-legacy]")).toContainText(
    "HostKeyAlias legacy-key isn't used."
  );
  await expect(page.locator("[data-testid=bulk-ssh-import-host-legacy]")).toContainText(
    "via SOCKS5 proxy proxy.example.test:1080"
  );
  await expect(page.locator("[data-testid=bulk-ssh-import-check-legacy]")).toHaveAttribute(
    "data-state",
    "checked"
  );
  await expect(page.locator("[data-testid=bulk-ssh-import]")).toHaveText("Import 3");
  await captureThemes(page, testInfo, "preview-warnings");

  // Select all clears, then ticks every host except the ProxyCommand ones.
  const selectAll = page.locator("[data-testid=bulk-ssh-import-select-all]");
  await selectAll.click();
  await selectAll.click();
  await expect(page.locator("[data-testid=bulk-ssh-import-check-ssm-worker]")).toHaveAttribute(
    "data-state",
    "unchecked"
  );
  await expect(page.locator("[data-testid=bulk-ssh-import]")).toHaveText("Import 3");

  // Ticked on purpose, the summary says it connects directly.
  await page.locator("[data-testid=bulk-ssh-import-check-tunnel]").click();
  await expect(page.locator("[data-testid=bulk-ssh-import-summary]")).toHaveText(
    "Adds 4 hosts (1 will connect directly, without its ProxyCommand)."
  );
  await captureThemes(page, testInfo, "proxy-ticked");
});
