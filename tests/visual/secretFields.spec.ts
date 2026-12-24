/**
 * #8081: every password and passphrase prompt renders through the one shared
 * secret field: a visible label above the input, no placeholder, and the
 * show/hide toggle. Opens the connect password prompt, the key passphrase
 * prompt, the unlock dialog, the backup restore dialog and the older-export
 * password import, checks each field, and screenshots each prompt in Dark and
 * Light to `screens/secret-fields/`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

const SCENARIO: VisualScenario = {
  credentialStore: { mode: "os_keychain", status: "unlocked" },
  openFile: { path: "/Users/alice/termihub-backup.json", text: "{}" },
  backupHeader: {
    createdAt: "2026-12-01T09:30:00Z",
    appVersion: "0.1.0",
    encrypted: true,
    needsPassphrase: true,
  },
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(async () => {
    const state = window.__visual.store.getState() as unknown as {
      loadCredentialStoreStatus(): Promise<void>;
    };
    await state.loadCredentialStoreStatus();
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

/** Calls one store action, without waiting on the promise it may return. */
async function storeAction(page: Page, action: string, args: unknown[]): Promise<void> {
  await page.evaluate(
    ({ action, args }) => {
      const state = window.__visual.store.getState() as unknown as Record<
        string,
        (...a: unknown[]) => unknown
      >;
      void state[action](...args);
    },
    { action, args }
  );
}

async function openSettingsBackup(page: Page): Promise<void> {
  await storeAction(page, "openSettingsTab", [{ category: "backup" }]);
  await page.locator(id("backup-restore-settings")).waitFor();
}

interface Prompt {
  name: string;
  /** The secret input's data-testid. */
  input: string;
  /** The label the field must show. */
  label: string;
  open(page: Page): Promise<void>;
}

const PROMPTS: Prompt[] = [
  {
    name: "password-prompt",
    input: "password-prompt-input",
    label: "SSH password",
    open: (page) => storeAction(page, "requestPassword", ["build.example.com", "ci"]),
  },
  {
    name: "key-passphrase-prompt",
    input: "password-prompt-input",
    label: "SSH key passphrase",
    open: (page) =>
      storeAction(page, "requestPassword", ["build.example.com", "ci", "", "key_passphrase"]),
  },
  {
    name: "unlock-dialog",
    input: "unlock-dialog-input",
    label: "Master password",
    open: (page) => storeAction(page, "setUnlockDialogOpen", [true]),
  },
  {
    name: "backup-restore",
    input: "backup-restore-passphrase",
    label: "Backup passphrase",
    open: async (page) => {
      await openSettingsBackup(page);
      await page.locator(id("backup-restore-btn")).click();
      await page.locator(id("backup-restore-choose-file")).click();
    },
  },
  {
    name: "vault-import",
    input: "vault-import-passphrase",
    label: "Export passphrase",
    open: async (page) => {
      await openSettingsBackup(page);
      await page.locator(id("older-password-import-btn")).click();
    },
  },
];

async function shoot(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "secret-fields", `${name}-1280x800-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

for (const prompt of PROMPTS) {
  test(`${prompt.name}: one secret field with a label and no placeholder`, async ({
    page,
  }, testInfo) => {
    await boot(page);
    await prompt.open(page);
    const input = page.locator(id(prompt.input));
    await input.waitFor();
    await settle(page);

    await expect(input).toHaveAttribute("type", "password");
    await expect(input).not.toHaveAttribute("placeholder", /.*/);
    const inputId = await input.getAttribute("id");
    expect(inputId).toBeTruthy();
    const label = page.locator(`label[for="${inputId}"]`);
    await expect(label).toBeVisible();
    await expect(label).toHaveText(prompt.label);
    // The label sits above the field.
    const labelBox = await label.boundingBox();
    const inputBox = await input.boundingBox();
    expect(labelBox && inputBox).toBeTruthy();
    expect(labelBox!.y + labelBox!.height).toBeLessThanOrEqual(inputBox!.y + 1);
    // The show/hide toggle sits beside it.
    await expect(input.locator("xpath=..").locator(".password-input__toggle")).toHaveAttribute(
      "aria-label",
      "Show password"
    );

    await shoot(page, prompt.name, testInfo);
  });
}

test("key passphrase prompt keeps its user@host whole and names what waits (#8469)", async ({
  page,
}) => {
  await boot(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await storeAction(page, "requestPassword", [
    "prod-db.example.com",
    "deploy",
    "",
    "key_passphrase",
    { keyPath: "/home/deploy/.ssh/id_ed25519" },
  ]);
  await storeAction(page, "requestPassword", [
    "prod-db.example.com",
    "deploy",
    "",
    "key_passphrase",
  ]);
  await page.locator(id("password-prompt-input")).waitFor();
  await settle(page);

  // The host is one line: never "deploy@prod-" / "db.example.com".
  const target = page.locator(id("password-prompt-target"));
  await expect(target).toHaveText("deploy@prod-db.example.com");
  const lines = await target.evaluate((el) => el.getClientRects().length);
  expect(lines).toBe(1);
  // The queue line uses the waiting prompt's own word.
  await expect(page.locator(id("password-prompt-queue"))).toHaveText(
    "1 more passphrase prompt waiting"
  );
});
