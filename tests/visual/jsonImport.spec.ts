/**
 * Import connections (JSON) (#8700), in the rendered app: the preview says how
 * many connections are new and which are already here (and skipped); a file
 * that is not a connections export says so in plain words and keeps Cancel and
 * "Choose another file…", offering Restore backup for a backup; the import
 * closes the dialog and raises the shared result toast with Show and Undo.
 * Restore backup opens on the picked file, named and read (#8746).
 * Each state is screenshotted in every built-in theme for human review.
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

const OPEN_FILE = { path: "/tmp/connections.json", text: '{"version":"2","children":[]}' };

/** An SSH connection at the top level. */
function ssh(name: string) {
  return {
    id: name,
    name,
    folderId: null,
    config: {
      type: "ssh",
      config: { host: `${name}.example.com`, port: 22, username: "ops", authMethod: "key" },
    },
  };
}

/** A file of three connections, two of which are already here. */
const REPEAT: VisualScenario = {
  openFile: OPEN_FILE,
  extraConnections: [ssh("web"), ssh("db"), ssh("cache")],
  jsonImport: {
    preview: {
      connectionCount: 3,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: false,
      connectionsPresent: 2,
      presentConnectionNames: ["web", "db"],
      agentsPresent: 0,
    },
    result: {
      connectionsImported: 1,
      connectionsSkipped: 2,
      credentialsImported: 0,
      agentsImported: 0,
      agentsSkipped: 0,
      sharedCredentialsImported: 0,
      warnings: [],
      importedConnectionIds: ["cache"],
      createdFolderIds: [],
    },
  },
};

/** A full backup picked by mistake: the preview fails, the header reads. */
const BACKUP: VisualScenario = {
  openFile: { path: "/tmp/termihub-backup.json", text: '{"format":"termihub-backup"}' },
  rejects: { preview_import: "Failed to parse import data: missing field `children`" },
  backupHeader: {
    createdAt: "2026-12-01T10:00:00Z",
    appVersion: "0.1.0",
    encrypted: true,
    needsPassphrase: true,
  },
};

/** A file that is no termiHub file at all. */
const OTHER: VisualScenario = {
  openFile: OPEN_FILE,
  rejects: {
    preview_import: "Failed to parse import data: expected value at line 1 column 1",
    read_backup_header: { kind: "invalidFile", message: "The file is not a termiHub backup." },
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

/** Screenshot the page in every theme under `json-import/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "json-import", `${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

/** Open Settings ▸ Import & migration and pick the scenario's file. */
async function openImport(page: Page, scenario: VisualScenario): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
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
  await page.locator("[data-testid=import-migration-json-import-btn]").click();
  await page.locator("[data-testid=import-dialog]").waitFor();
}

test("a repeat import names what is already here and ends with Show and Undo", async ({
  page,
}, testInfo) => {
  await openImport(page, REPEAT);
  await expect(page.locator("[data-testid=import-dialog-present]")).toContainText(
    "1 new connection · 2 already here (skipped)"
  );
  await expect(page.locator("[data-testid=import-dialog-present-names]")).toHaveText(
    "Already here: web, db"
  );
  await captureThemes(page, testInfo, "preview");

  await page.locator("[data-testid=import-submit]").click();
  await expect(page.locator("[data-testid=import-dialog]")).toHaveCount(0);
  const toast = page.locator("[data-testid=connection-import-result-toast]");
  await expect(toast).toContainText(
    "Imported 1 connection into Connections, skipped 2 that already exist"
  );
  // Show is the link; Undo is the only button (#9110).
  await expect(page.locator("[data-testid=connection-import-result-show]")).toHaveClass(
    /th-toast__link/
  );
  await expect(page.locator("[data-testid=connection-import-result-undo]")).toBeVisible();
  await expect(toast.locator("[data-cancel]")).toHaveCount(0);
  await captureThemes(page, testInfo, "result-toast");
});

test("a backup picked by mistake offers Restore backup", async ({ page }, testInfo) => {
  await openImport(page, BACKUP);
  await expect(page.locator("[data-testid=import-dialog-error]")).toContainText(
    "This is a termiHub backup, not a connections export."
  );
  await expect(page.locator("[data-testid=import-dialog-restore-backup]")).toBeVisible();
  await expect(page.locator("[data-testid=import-dialog-choose-another]")).toBeVisible();
  await captureThemes(page, testInfo, "wrong-file-backup");
});

test("Restore backup opens on the picked file, past the file pick", async ({ page }, testInfo) => {
  await openImport(page, BACKUP);
  await page.locator("[data-testid=import-dialog-restore-backup]").click();
  await expect(page.locator("[data-testid=import-dialog]")).toHaveCount(0);
  await expect(page.locator("[data-testid=backup-restore-file-name]")).toHaveText(
    "termihub-backup.json"
  );
  await expect(page.locator("[data-testid=backup-restore-header]")).toContainText(
    "by termiHub 0.1.0 · encrypted"
  );
  await expect(page.locator("[data-testid=backup-restore-passphrase]")).toBeVisible();
  await expect(page.locator("[data-testid=backup-restore-preview]")).toBeEnabled();
  await expect(page.locator("[data-testid=backup-restore-choose-file]")).toBeVisible();
  await captureThemes(page, testInfo, "restore-pivot-file");
});

test("another file keeps Cancel and Choose another file", async ({ page }, testInfo) => {
  await openImport(page, OTHER);
  await expect(page.locator("[data-testid=import-dialog-error]")).toContainText(
    "This isn't a termiHub connections export."
  );
  await expect(page.locator("[data-testid=import-dialog-choose-another]")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
  await captureThemes(page, testInfo, "not-an-export");
});
